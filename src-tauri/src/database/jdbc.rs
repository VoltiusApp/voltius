use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// Longest reply line accepted from the worker. Result budgets stay below it.
const MAX_REPLY: u64 = 16 * 1024 * 1024;

/// Request lines to the worker. The request thread and `cancel` share it, so a cancel
/// line can be written while a request waits for its reply.
struct Channel<W> {
    input: Mutex<W>,
    /// Sequence number of the request awaiting its reply, 0 when idle.
    active: AtomicU64,
}

impl<W: Write> Channel<W> {
    fn new(input: W) -> Self {
        Self {
            input: Mutex::new(input),
            active: AtomicU64::new(0),
        }
    }

    fn write(&self, data: &Value) -> io::Result<()> {
        let mut input = self
            .input
            .lock()
            .map_err(|_| io::Error::other("driver input unavailable"))?;
        serde_json::to_writer(&mut *input, data)?;
        input.write_all(b"\n")?;
        input.flush()
    }

    /// Sends request `seq` and makes it the one `cancel` targets.
    fn send(&self, seq: u64, mut data: Value) -> io::Result<()> {
        if let Some(fields) = data.as_object_mut() {
            fields.insert("seq".into(), json!(seq));
        }
        self.write(&data)?;
        self.active.store(seq, Ordering::SeqCst);
        Ok(())
    }

    fn finish(&self) {
        self.active.store(0, Ordering::SeqCst);
    }

    /// Asks the worker to cancel the request in flight. The worker never answers this
    /// line; the interrupted request replies with its own error.
    fn cancel(&self) -> Result<(), String> {
        let seq = self.active.load(Ordering::SeqCst);
        if seq == 0 {
            return Ok(());
        }
        self.write(&json!({"op": "cancel", "seq": seq}))
            .map_err(|_| "The database driver did not accept the cancel request".into())
    }
}

pub struct Process {
    child: Mutex<Child>,
    channel: Channel<ChildStdin>,
}

impl Process {
    pub fn stop(&self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    /// Cancels the running statement. The connection stays open.
    pub fn cancel(&self) -> Result<(), String> {
        self.channel.cancel()
    }
}

pub struct Worker {
    process: Arc<Process>,
    output: BufReader<ChildStdout>,
    next: u64,
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.process.stop();
    }
}

const LOGIN_FAILED: &str =
    "The database driver stopped before confirming the connection. No SQL was submitted.";
const DISCONNECTED: &str =
    "Database driver disconnected. Reconnect and verify any pending writes before retrying.";

impl Worker {
    /// Starts the worker, logs in and returns the server version it reports.
    pub fn connect(resources: &Path, login: Value) -> Result<(Self, Arc<Process>, String), String> {
        let jar = resources.join("database-jdbc-1.0.jar");
        if !jar.is_file() {
            return Err("The JDBC driver pack is missing from this build".into());
        }
        // The JVM resolves these against the explicit resource working directory. Its
        // class loader cannot open JARs through Windows verbatim paths from Tauri.
        let classpath = if cfg!(windows) {
            "database-jdbc-1.0.jar;drivers/*"
        } else {
            "database-jdbc-1.0.jar:drivers/*"
        };
        let exe = if cfg!(windows) { "java.exe" } else { "java" };
        let java = resources.join("runtime").join("bin").join(exe);
        if !java.is_file() {
            return Err("The database runtime is missing from this build".into());
        }
        let mut command = Command::new(java);
        command
            .args(["-Xmx192m", "-XX:+ExitOnOutOfMemoryError", "-cp"])
            .arg(classpath)
            .arg("app.voltius.database.JdbcWorker")
            .current_dir(resources)
            .env_remove("JAVA_TOOL_OPTIONS")
            .env_remove("JDK_JAVA_OPTIONS")
            .env_remove("_JAVA_OPTIONS")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .spawn()
            .map_err(|_| "Could not start the database driver")?;
        let input = child.stdin.take().ok_or("Missing driver input");
        let output = child.stdout.take().ok_or("Missing driver output");
        let (input, output) = match (input, output) {
            (Ok(input), Ok(output)) => (input, output),
            (Err(e), _) | (_, Err(e)) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.into());
            }
        };
        let process = Arc::new(Process {
            child: Mutex::new(child),
            channel: Channel::new(input),
        });
        let mut worker = Self {
            process: Arc::clone(&process),
            output: BufReader::new(output),
            next: 0,
        };
        // The login line carries no sequence number; nothing can be cancelled yet.
        process
            .channel
            .write(&login)
            .map_err(|_| LOGIN_FAILED.to_owned())?;
        let info = worker.receive(LOGIN_FAILED)?;
        let version = info
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .chars()
            .take(200)
            .collect();
        Ok((worker, process, version))
    }

    pub fn request(&mut self, data: Value) -> Result<Value, String> {
        self.next += 1;
        let result = match self.process.channel.send(self.next, data) {
            Ok(()) => self.receive(DISCONNECTED),
            Err(_) => Err(DISCONNECTED.to_owned()),
        };
        self.process.channel.finish();
        result
    }

    fn receive(&mut self, disconnect_message: &str) -> Result<Value, String> {
        let failed = || disconnect_message.to_owned();
        let mut reply = Vec::new();
        (&mut self.output)
            .take(MAX_REPLY)
            .read_until(b'\n', &mut reply)
            .map_err(|_| failed())?;
        if reply.last() != Some(&b'\n') {
            self.process.stop();
            return Err(failed());
        }
        let value: Value = serde_json::from_slice(&reply).map_err(|_| failed())?;
        if let Some(error) = value.get("error").and_then(Value::as_str) {
            return Err(error.chars().take(2048).collect());
        }
        value.get("ok").cloned().ok_or_else(failed)
    }
}

pub fn transaction(worker: &mut Worker, op: &str) -> Result<(), String> {
    worker.request(json!({ "op": op })).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_targets_only_the_request_in_flight() {
        let channel = Channel::new(Vec::new());
        channel.cancel().unwrap();
        channel
            .send(7, json!({"op": "query", "sql": "SELECT pg_sleep(60)"}))
            .unwrap();
        channel.cancel().unwrap();
        channel.finish();
        channel.cancel().unwrap();
        let written = channel.input.into_inner().unwrap();
        let lines: Vec<Value> = String::from_utf8(written)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            lines,
            vec![
                json!({"op": "query", "sql": "SELECT pg_sleep(60)", "seq": 7}),
                json!({"op": "cancel", "seq": 7}),
            ]
        );
    }

    #[test]
    #[ignore = "requires a packaged JDBC runtime"]
    fn packaged_worker_answers_handshake_from_canonical_resource_directory() {
        let directory = std::env::var_os("VOLTIUS_TEST_DATABASE_RESOURCES")
            .expect("Set VOLTIUS_TEST_DATABASE_RESOURCES to the extracted database directory");
        let resources = Path::new(&directory).canonicalize().unwrap();
        // An unknown engine gets an application-level reply without contacting a server.
        let profile = json!({"engine":"probe","host":"localhost","port":1,"database":"test"});
        let Err(message) = Worker::connect(&resources, profile) else {
            panic!("The diagnostic profile unexpectedly connected");
        };
        assert!(message.starts_with("Connection failed."), "{message}");
    }
}
