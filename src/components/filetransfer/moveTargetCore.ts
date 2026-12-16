import type { FileEntry } from "@/components/filetransfer/SFTPTypes";
import { joinPath, parentDir } from "@/lib/paths";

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
