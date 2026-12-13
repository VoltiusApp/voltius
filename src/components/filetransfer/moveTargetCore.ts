import type { FileEntry } from "@/components/filetransfer/SFTPTypes";

// Pure path helpers shared by the intra-pane drag-to-move flow. A path is
// treated as backslash-separated only when it contains no forward slash, which
// mirrors the sep logic used in FilePane's rename handler so local Windows /
// UNC paths and remote POSIX paths are handled consistently.

export function pathSep(path: string): "/" | "\\" {
  return path.includes("/") ? "/" : "\\";
}

const DRIVE_SPEC = /^[A-Za-z]:$/;

/** "C:" alone is drive-relative on Windows, so a drive root keeps its separator. */
export function withDriveRootSep(path: string, sep: "/" | "\\"): string {
  return DRIVE_SPEC.test(path) ? path + sep : path;
}

/** Parent directory, or "" when `path` has none. */
export function parentDir(path: string): string {
  const sep = pathSep(path);
  const trimmed = path.replace(/[/\\]+$/, "");
  if (DRIVE_SPEC.test(trimmed)) return "";
  if (path.startsWith("\\\\") || path.startsWith("//")) {
    const parts = trimmed.split(/[/\\]/).filter(Boolean);
    return parts.length <= 1 ? "" : sep + sep + parts.slice(0, -1).join(sep);
  }
  const idx = trimmed.lastIndexOf(sep);
  if (idx < 0) return "";
  if (idx === 0) return sep; // "/foo" -> "/"
  return withDriveRootSep(trimmed.slice(0, idx), sep);
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function joinPath(dir: string, name: string): string {
  const sep = pathSep(dir);
  const base = dir === "/" ? "" : dir.replace(/[/\\]+$/, "");
  return `${base}${sep}${name}`;
}

// Normalize for comparison: unify separators and drop trailing slashes.
function norm(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
}

/** `path` is `dir` itself or anywhere beneath it, with `\` and `/` treated alike
 *  so Windows paths (`C:\data` vs `C:\data\sub`) are caught too. */
export function isSameOrUnder(path: string, dir: string): boolean {
  const p = norm(path);
  const d = norm(dir);
  return p === d || p.startsWith(d.endsWith("/") ? d : d + "/");
}

export function isValidMoveTarget(files: FileEntry[], targetDir: string): boolean {
  if (files.length === 0) return false;
  const target = norm(targetDir);
  // A pane's selection always comes from one directory listing, so files[0]'s
  // parent represents the source directory of the whole selection.
  const srcParent = norm(parentDir(files[0].path));
  if (target === srcParent) return false; // already in this directory
  for (const file of files) {
    if (target === norm(file.path)) return false; // dropped onto itself
    if (file.isDir && isSameOrUnder(target, file.path)) return false; // into own descendant
  }
  return true;
}

export interface MoveTarget { from: string; to: string; name: string; isDir: boolean; }

export function buildMoveTargets(files: FileEntry[], targetDir: string): MoveTarget[] {
  return files.map((file) => ({
    from: file.path,
    to: joinPath(targetDir, file.name),
    name: file.name,
    isDir: file.isDir,
  }));
}
