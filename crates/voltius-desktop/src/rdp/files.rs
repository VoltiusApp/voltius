use crate::RemoteFile;
use ironrdp_cliprdr::is_windows_device_name;
use ironrdp_cliprdr::pdu::{ClipboardFileAttributes, FileDescriptor};
use std::path::PathBuf;

pub(crate) fn safe_relative(remote: &str) -> Option<PathBuf> {
    if remote.contains('\0') {
        return None;
    }
    let mut path = PathBuf::new();
    for (position, part) in remote.split(['\\', '/']).enumerate() {
        let drive = position == 0 && part.as_bytes().get(1) == Some(&b':');
        if part.is_empty() || part == "." || part == ".." || drive {
            return None;
        }
        let clean = part.trim_end_matches(['.', ' ']);
        let stem = clean.split('.').next().unwrap_or("").trim_end();
        if clean.is_empty() || is_windows_device_name(stem) {
            return None;
        }
        path.push(clean.replace(['<', '>', ':', '"', '|', '?', '*'], "_"));
    }
    (!path.as_os_str().is_empty()).then_some(path)
}

pub(crate) fn remote_files(list: &[FileDescriptor]) -> Vec<RemoteFile> {
    list.iter()
        .enumerate()
        .filter_map(|(index, file)| {
            let wire = match &file.relative_path {
                Some(dir) => format!("{dir}\\{}", file.name),
                None => file.name.clone(),
            };
            let path = safe_relative(&wire)?;
            let path = path
                .components()
                .map(|part| part.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            let is_dir = file
                .attributes
                .is_some_and(|a| a.contains(ClipboardFileAttributes::DIRECTORY));
            Some(RemoteFile {
                index: index as u32,
                path,
                size: file.file_size,
                is_dir,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsafe_remote_paths_are_rejected() {
        for bad in [
            "..\\x",
            "a\\..\\b",
            "C:\\x",
            "\\\\srv\\x",
            "/etc/passwd",
            "",
            "CON",
            "dir\\nul.txt",
            "CON ",
            "nul .",
            "NUL .txt",
            "a\0b",
        ] {
            assert_eq!(safe_relative(bad), None, "{bad:?}");
        }
        assert_eq!(
            safe_relative("dir\\sub\\f.txt"),
            Some(PathBuf::from("dir").join("sub").join("f.txt"))
        );
        assert_eq!(safe_relative("a?b.txt. "), Some(PathBuf::from("a_b.txt")));
    }

    #[test]
    fn remote_files_keep_indices_and_drop_unsafe_entries() {
        let list = [
            FileDescriptor::new("a.txt").with_file_size(3),
            FileDescriptor::new("x").with_relative_path(".."),
            FileDescriptor::new("d").with_attributes(ClipboardFileAttributes::DIRECTORY),
            FileDescriptor::new("b").with_relative_path("d"),
        ];
        let files = remote_files(&list);
        assert_eq!(files.iter().map(|f| f.index).collect::<Vec<_>>(), [0, 2, 3]);
        assert_eq!(
            files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            ["a.txt", "d", "d/b"]
        );
        assert_eq!(
            files.iter().map(|f| f.is_dir).collect::<Vec<_>>(),
            [false, true, false]
        );
        assert_eq!(files[0].size, Some(3));
    }
}
