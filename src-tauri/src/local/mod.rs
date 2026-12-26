pub mod flatpak;
pub mod session;
pub mod trust;

/// A shell as found on disk, and the file it resolves to once symlinks are followed.
#[cfg(not(windows))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellPath {
    pub path: String,
    pub target: String,
}

#[cfg(not(windows))]
impl ShellPath {
    pub fn new(path: &str, target: &str) -> Self {
        let target = if target.is_empty() { path } else { target };
        Self {
            path: path.to_string(),
            target: target.to_string(),
        }
    }
}
