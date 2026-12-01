use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};

pub struct Process(Arc<Mutex<Child>>);

impl Process {
    pub fn stop(&self) {
        if let Ok(mut child) = self.0.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub struct Worker {
    process: Arc<Process>,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.process.stop();
    }
}

impl Worker {
    pub fn connect(resources: &Path, profile: Value) -> Result<(Self, Arc<Process>), String> {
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
        let input = child.stdin.take().ok_or("Missing driver input")?;
        let output = BufReader::new(child.stdout.take().ok_or("Missing driver output")?);
        let process = Arc::new(Process(Arc::new(Mutex::new(child))));
        let mut worker = Self {
            process: Arc::clone(&process),
            input,
            output,
        };
        worker.exchange(
            &profile,
            "The database driver stopped before confirming the connection. No SQL was submitted.",
        )?;
        Ok((worker, process))
    }

    pub fn request(&mut self, data: &Value) -> Result<Value, String> {
        self.exchange(
            data,
            "Database driver disconnected. Reconnect and verify any pending writes before retrying.",
        )
    }

    fn exchange(&mut self, data: &Value, disconnect_message: &str) -> Result<Value, String> {
        let failed = || disconnect_message.to_owned();
        serde_json::to_writer(&mut self.input, data).map_err(|_| failed())?;
        self.input
            .write_all(b"\n")
            .and_then(|_| self.input.flush())
            .map_err(|_| failed())?;
        let mut reply = Vec::new();
        (&mut self.output)
            .take(16 * 1024 * 1024)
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
    worker.request(&json!({"op": op})).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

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
