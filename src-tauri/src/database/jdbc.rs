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
        let classpath = std::env::join_paths([jar, resources.join("drivers").join("*")])
            .map_err(|_| "Invalid application resource path")?;
        let exe = if cfg!(windows) { "java.exe" } else { "java" };
        let java = std::env::var_os("JAVA_HOME")
            .map(std::path::PathBuf::from)
            .map(|dir| dir.join("bin").join(exe))
            .into_iter()
            .chain(
                std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                    .map(|dir| dir.join(exe)),
            )
            .find(|file| file.is_absolute() && file.is_file())
            .ok_or("Java 17 or newer is required for server connections")?;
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
        worker.request(&profile)?;
        Ok((worker, process))
    }

    pub fn request(&mut self, data: &Value) -> Result<Value, String> {
        let failed = || {
            "Database driver disconnected. Reconnect before retrying; check the transaction outcome.".to_string()
        };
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
