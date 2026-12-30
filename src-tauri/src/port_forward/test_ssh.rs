//! In-process SSH server for exercising `pipe::pump` against a real
//! `direct-tcpip` channel.

use russh::kex::dh::groups::DhGroup;
use russh::keys::ssh_key::private::Ed25519Keypair;
use russh::keys::PrivateKey;
use russh::server::{Auth, ChannelOpenHandle, Msg as ServerMsg, Response, Session};
use russh::{Channel, ChannelMsg};
use std::borrow::Cow;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

/// Derived at runtime rather than embedded as a key file: the client here
/// accepts any host key, so the seed only has to be stable within a test run.
pub fn host_key() -> PrivateKey {
    let mut seed = [0u8; 32];
    for (i, b) in seed.iter_mut().enumerate() {
        *b = i as u8;
    }
    Ed25519Keypair::from_seed(&seed).into()
}

pub fn served_key() -> String {
    host_key()
        .public_key()
        .fingerprint(russh::keys::ssh_key::HashAlg::Sha256)
        .to_string()
}

pub const GREETING: &[u8] = b"HTTP/1.1 200 OK\r\n\r\n";
pub const SAW_EOF: &[u8] = b"SAW-EOF";

#[derive(Clone, Copy)]
pub enum Behavior {
    /// Write a response, then end the channel — a keep-alive server hanging up.
    GreetThenClose,
    /// Wait for the client's EOF, then answer and end the channel.
    AnswerOnEof,
}

struct TestServer {
    behavior: Behavior,
}

impl russh::server::Handler for TestServer {
    type Error = russh::Error;

    async fn auth_none(&mut self, _user: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Accept)
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<ServerMsg>,
        _host_to_connect: &str,
        _port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        let behavior = self.behavior;
        tokio::spawn(async move {
            let (mut read_half, write_half) = channel.split();
            let reply_body = match behavior {
                Behavior::GreetThenClose => GREETING,
                Behavior::AnswerOnEof => {
                    loop {
                        match read_half.wait().await {
                            Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
                            _ => {}
                        }
                    }
                    SAW_EOF
                }
            };
            let mut writer = write_half.make_writer();
            let _ = writer.write_all(reply_body).await;
            let _ = write_half.eof().await;
            let _ = write_half.close().await;
        });
        Ok(())
    }
}

/// Accepts anyone and relays each direct-tcpip channel to the TCP address it names.
pub struct Relay;

/// Answers a direct-tcpip open by piping the channel to `host:port` over TCP.
pub async fn relay(
    channel: Channel<ServerMsg>,
    host: &str,
    port: u32,
    reply: ChannelOpenHandle,
) -> Result<(), russh::Error> {
    let mut tcp = tokio::net::TcpStream::connect((host, port as u16)).await?;
    reply.accept().await;
    tokio::spawn(async move {
        let _ = tokio::io::copy_bidirectional(&mut channel.into_stream(), &mut tcp).await;
    });
    Ok(())
}

impl russh::server::Handler for Relay {
    type Error = russh::Error;

    async fn auth_none(&mut self, _: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Accept)
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<ServerMsg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        relay(channel, host, port, reply).await
    }
}

/// Signs anyone in and answers every channel with `OK` after noting what it was asked for.
pub struct Recorder(pub Arc<std::sync::Mutex<Vec<String>>>);

async fn answer_ok(channel: Channel<ServerMsg>) {
    let (_read, write) = channel.split();
    let mut writer = write.make_writer();
    let _ = writer.write_all(b"OK").await;
    let _ = write.eof().await;
    let _ = write.close().await;
}

impl russh::server::Handler for Recorder {
    type Error = russh::Error;

    async fn auth_none(&mut self, _: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Accept)
    }

    async fn auth_password(&mut self, _: &str, _: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Accept)
    }

    async fn channel_open_direct_streamlocal(
        &mut self,
        channel: Channel<ServerMsg>,
        socket_path: &str,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        self.0
            .lock()
            .unwrap()
            .push(format!("streamlocal {socket_path}"));
        reply.accept().await;
        tokio::spawn(answer_ok(channel));
        Ok(())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<ServerMsg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        self.0.lock().unwrap().push(format!("tcpip {host}:{port}"));
        reply.accept().await;
        tokio::spawn(answer_ok(channel));
        Ok(())
    }
}

pub const CODE: &str = "123456";

/// Signs in only with the verification code `CODE`, then relays like `Relay`.
pub struct CodeGate;

impl russh::server::Handler for CodeGate {
    type Error = russh::Error;

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _: &str,
        _: &str,
        response: Option<Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        let Some(mut answers) = response else {
            return Ok(Auth::Partial {
                name: Cow::Borrowed(""),
                instructions: Cow::Borrowed(""),
                prompts: Cow::Owned(vec![(Cow::Borrowed("Verification code:"), false)]),
            });
        };
        Ok(if answers.next().as_deref() == Some(CODE.as_bytes()) {
            Auth::Accept
        } else {
            Auth::Reject {
                proceed_with_methods: None,
                partial_success: false,
            }
        })
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<ServerMsg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        relay(channel, host, port, reply).await
    }
}

/// Serves one `CodeGate` connection offering keyboard-interactive only, and returns the port.
pub async fn serve_code_gate() -> u16 {
    let config = russh::server::Config {
        methods: (&[russh::MethodKind::KeyboardInteractive][..]).into(),
        auth_rejection_time: Duration::ZERO,
        auth_rejection_time_initial: Some(Duration::ZERO),
        ..Default::default()
    };
    serve_one(config, CodeGate).await
}

pub struct TestClient;

impl russh::client::Handler for TestClient {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

pub struct TestSession {
    _handle: Arc<russh::client::Handle<TestClient>>,
}

/// Start a one-connection SSH server and return an open `direct-tcpip` channel
/// to it. The returned `TestSession` keeps the client session alive.
pub async fn open_direct_channel(behavior: Behavior) -> (TestSession, Channel<russh::client::Msg>) {
    let mut handle = connect_to_server(
        russh::client::Config::default(),
        Default::default(),
        behavior,
    )
    .await
    .unwrap();
    assert!(handle.authenticate_none("test").await.unwrap().success());

    let channel = handle
        .channel_open_direct_tcpip("127.0.0.1", 80, "127.0.0.1", 0)
        .await
        .unwrap();

    (
        TestSession {
            _handle: Arc::new(handle),
        },
        channel,
    )
}

/// Serve one connection on a loopback port with `handler` (the host key is filled
/// in here) and return the port.
pub async fn serve_one<H>(mut server_config: russh::server::Config, handler: H) -> u16
where
    H: russh::server::Handler + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();

    server_config.keys = vec![host_key()];
    let server_config = Arc::new(server_config);
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        if let Ok(session) = russh::server::run_stream(server_config, stream, handler).await {
            let _ = session.await;
        }
    });
    port
}

/// Serve one connection offering only `server_preferred`, and return the port —
/// for callers that need to reach the listener without `russh::client::connect`.
pub async fn spawn_server(server_preferred: russh::Preferred, behavior: Behavior) -> u16 {
    serve_one(
        russh::server::Config {
            preferred: server_preferred,
            ..Default::default()
        },
        TestServer { behavior },
    )
    .await
}

/// Serve one connection offering only `server_preferred`, and complete the key exchange with it.
pub async fn connect_to_server(
    client_config: russh::client::Config,
    server_preferred: russh::Preferred,
    behavior: Behavior,
) -> Result<russh::client::Handle<TestClient>, russh::Error> {
    let port = spawn_server(server_preferred, behavior).await;
    russh::client::connect(Arc::new(client_config), ("127.0.0.1", port), TestClient).await
}

/// Answers every group exchange with the same group, whatever the client asked for.
struct FixedGroup(DhGroup);

impl russh::server::Handler for FixedGroup {
    type Error = russh::Error;

    async fn lookup_dh_gex_group(
        &mut self,
        _: &russh::client::GexParams,
    ) -> Result<Option<DhGroup>, Self::Error> {
        Ok(Some(self.0.clone()))
    }
}

/// Complete the key exchange with a server that offers `kex` and has only `group` for a group exchange.
pub async fn connect_to_group_exchange(
    client_config: russh::client::Config,
    kex: &[russh::kex::Name],
    group: DhGroup,
) -> Result<russh::client::Handle<TestClient>, russh::Error> {
    let config = russh::server::Config {
        preferred: russh::Preferred {
            kex: kex.to_vec().into(),
            ..Default::default()
        },
        ..Default::default()
    };
    let port = serve_one(config, FixedGroup(group)).await;
    russh::client::connect(Arc::new(client_config), ("127.0.0.1", port), TestClient).await
}

/// A connected loopback TCP pair: the local end a client would hold, and the
/// end `pump` bridges onto the SSH channel.
pub async fn tcp_pair() -> (tokio::net::TcpStream, tokio::net::TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let connect = tokio::spawn(async move { tokio::net::TcpStream::connect(addr).await.unwrap() });
    let (accepted, _) = listener.accept().await.unwrap();
    (connect.await.unwrap(), accepted)
}
