import type { FileEntry } from "./SFTPTypes";

/** Rows of a tree view: each expanded folder's arranged children follow it, one level deeper. */
export function flattenTree(
  top: FileEntry[],
  children: Readonly<Record<string, FileEntry[]>>,
  expanded: ReadonlySet<string>,
  arrange: (list: FileEntry[]) => FileEntry[],
): { rows: FileEntry[]; depthOf: Map<string, number> } {
  const depthOf = new Map<string, number>();
  const walk = (list: FileEntry[], depth: number): FileEntry[] => list.flatMap((f) => {
    depthOf.set(f.path, depth);
    const kids = f.isDir && expanded.has(f.path) ? children[f.path] : undefined;
    return kids ? [f, ...walk(arrange(kids), depth + 1)] : [f];
  });
  return { rows: walk(top, 0), depthOf };
}
