use crate::known_hosts::KnownHostsStore;
use crate::ssh::client::{connect_authenticated, HopRoute, DEFAULT_AUTH_TIMEOUT};
use crate::ssh::exec::run_captured;
use crate::ssh::test_docker::{container_name, docker, ensure_built, Container};
use std::io::Read;
use std::net::TcpStream;
use std::sync::Arc;
use std::time::{Duration, Instant};

const DOCKERFILE: &str = include_str!("interop/Dockerfile");
const SERVE: &str = include_str!("interop/serve.sh");
const USER: &str = "tester";
const PASSWORD: &str = "voltius";

#[derive(Debug, Clone, Copy, PartialEq)]
enum Auth {
    Key,
    Certificate,
    Password,
}

struct Server {
    name: &'static str,
    daemon: &'static str,
    host_key: &'static str,
    user_key: &'static str,
    auth: Auth,
    sshd_config: &'static str,
    needs_legacy: bool,
}

impl Server {
    const fn openssh(
        name: &'static str,
        host_key: &'static str,
        user_key: &'static str,
        auth: Auth,
        sshd_config: &'static str,
    ) -> Self {
        Self {
            name,
            daemon: "openssh",
            host_key,
            user_key,
            auth,
            sshd_config,
            needs_legacy: false,
        }
    }

    const fn dropbear(name: &'static str, key: &'static str, auth: Auth) -> Self {
        Self {
            daemon: "dropbear",
            ..Self::openssh(name, key, key, auth, "")
        }
    }

    const fn legacy_only(self) -> Self {
        Self {
            needs_legacy: true,
            ..self
        }
    }
}

const SERVERS: &[Server] = &[
    Server::openssh("openssh-ed25519", "ed25519", "ed25519", Auth::Key, ""),
    Server::openssh("openssh-password", "ed25519", "ed25519", Auth::Password, ""),
    Server::openssh(
        "openssh-rsa-sha2-512",
        "rsa",
        "rsa",
        Auth::Key,
        "HostKeyAlgorithms rsa-sha2-512\nPubkeyAcceptedAlgorithms rsa-sha2-512",
    ),
    Server::openssh(
        "openssh-rsa-sha2-256",
        "rsa",
        "rsa",
        Auth::Key,
        "HostKeyAlgorithms rsa-sha2-256\nPubkeyAcceptedAlgorithms rsa-sha2-256",
    ),
    Server::openssh(
        "openssh-ed25519-cert",
        "ed25519",
        "ed25519",
        Auth::Certificate,
        "",
    ),
    Server::openssh("openssh-rsa-cert", "ed25519", "rsa", Auth::Certificate, ""),
    Server::openssh(
        "openssh-ssh-rsa-sha1",
        "rsa",
        "rsa",
        Auth::Key,
        "HostKeyAlgorithms ssh-rsa\nPubkeyAcceptedAlgorithms ssh-rsa",
    ),
    Server::openssh(
        "openssh-legacy-cbc",
        "ed25519",
        "ed25519",
        Auth::Key,
        "KexAlgorithms diffie-hellman-group14-sha1\nCiphers aes128-cbc\nMACs hmac-sha1",
    )
    .legacy_only(),
    Server::openssh(
        "openssh-legacy-3des",
        "ed25519",
        "ed25519",
        Auth::Key,
        "KexAlgorithms diffie-hellman-group1-sha1\nCiphers 3des-cbc\nMACs hmac-sha1",
    )
    .legacy_only(),
    Server::dropbear("dropbear-ed25519", "ed25519", Auth::Key),
    Server::dropbear("dropbear-rsa", "rsa", Auth::Key),
    Server::dropbear("dropbear-password", "ed25519", Auth::Password),
];

fn start(server: &Server, image: &str) -> Container {
    let auth = format!("{:?}", server.auth).to_lowercase();
    let env = [
        ("DAEMON", server.daemon),
        ("HOST_KEY", server.host_key),
        ("USER_KEY", server.user_key),
        ("AUTH", auth.as_str()),
        ("SSHD_CONFIG", server.sshd_config),
    ]
    .map(|(k, v)| format!("{k}={v}"));
    let mut args = vec!["-p", "127.0.0.1::22"];
    for kv in &env {
        args.extend(["-e", kv.as_str()]);
    }
    args.extend([image, "sh", "-c", SERVE]);
    Container::run(container_name("voltius-interop", server.name), &args)
}

fn greets(port: u16) -> bool {
    let mut banner = [0u8; 8];
    TcpStream::connect(("127.0.0.1", port))
        .and_then(|mut s| {
            s.set_read_timeout(Some(Duration::from_secs(2)))?;
            s.read_exact(&mut banner)
        })
        .is_ok_and(|()| &banner == b"SSH-2.0-")
}

fn exec(container: &str, argv: &[&str]) -> String {
    let mut args = vec!["exec", container];
    args.extend_from_slice(argv);
    String::from_utf8(docker(&args).stdout).unwrap()
}

async fn login(
    port: u16,
    fingerprint: &str,
    password: Option<&str>,
    key: Option<&str>,
    legacy: bool,
) -> Result<(), String> {
    let pinned = KnownHostsStore::pinned(&[("127.0.0.1", port, fingerprint)]);
    let (handle, _) = connect_authenticated(
        Arc::new(pinned),
        "127.0.0.1",
        port,
        USER,
        password,
        key,
        None,
        legacy,
        &HopRoute::default(),
        DEFAULT_AUTH_TIMEOUT,
    )
    .await?;
    let ran = run_captured(&handle, "echo voltius-ok").await?;
    match (ran.code, ran.stdout_text().as_str()) {
        (Some(0), "voltius-ok\n") => Ok(()),
        (code, out) => Err(format!("exec gave {code:?} {out:?} {:?}", ran.stderr)),
    }
}

/// Logs in with legacy algorithms off, then on; returns every outcome that differs from `server`'s.
async fn check(server: &Server, image: &str) -> Vec<String> {
    let host = start(server, image);
    let port = host.host_port("22");
    let deadline = Instant::now() + Duration::from_secs(60);
    while !greets(port) {
        if Instant::now() > deadline {
            let logs = docker(&["logs", &host.0]);
            return vec![format!(
                "{}: never served SSH\n{}",
                server.name,
                String::from_utf8_lossy(&logs.stderr)
            )];
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let fingerprint = exec(&host.0, &["ssh-keygen", "-lf", "/k/host.pub"]);
    let fingerprint = fingerprint.split_whitespace().nth(1).unwrap().to_string();
    let key = match server.auth {
        Auth::Password => None,
        Auth::Key => Some(exec(&host.0, &["cat", "/k/user"])),
        Auth::Certificate => Some(exec(&host.0, &["cat", "/k/user", "/k/user-cert.pub"])),
    };
    let password = (server.auth == Auth::Password).then_some(PASSWORD);

    let mut problems = Vec::new();
    for legacy in [false, true] {
        let attempt = login(port, &fingerprint, password, key.as_deref(), legacy);
        let outcome = tokio::time::timeout(Duration::from_secs(30), attempt)
            .await
            .unwrap_or_else(|_| Err("timed out".into()));
        let shown = outcome.as_ref().err().map_or("connected", String::as_str);
        println!("{:<22} legacy={legacy:<5} {shown}", server.name);
        let expected = legacy || !server.needs_legacy;
        let problem = match outcome {
            Ok(()) if !expected => Some("connected without legacy algorithms".to_string()),
            Err(e) if expected || !e.contains("No common") => Some(e),
            _ => None,
        };
        problems.extend(problem.map(|p| format!("{} legacy={legacy}: {p}", server.name)));
    }
    if !problems.is_empty() {
        let logs = docker(&["logs", &host.0]);
        problems.push(String::from_utf8_lossy(&logs.stderr).into_owned());
    }
    problems
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs docker"]
async fn the_app_logs_in_to_real_openssh_and_dropbear_servers() {
    let image = ensure_built("voltius-ssh-interop", "alpine:3.22", DOCKERFILE);
    let mut problems = Vec::new();
    for server in SERVERS {
        problems.extend(check(server, &image).await);
    }
    assert!(problems.is_empty(), "{}", problems.join("\n\n"));
}
