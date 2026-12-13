import { useEffect, useRef, useState } from "react";
import type { FileEntry } from "./SFTPTypes";
import { listDir } from "./useDirListing";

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

/** Listings of the expanded folders, read again whenever `reloadKey` changes; a folder that can't be read lists nothing. */
export function useTreeChildren(isLocal: boolean, sftpId: string | null, expanded: readonly string[], reloadKey: unknown) {
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({});
  const readFor = useRef(new Map<string, unknown>());
  const endpoint = `${isLocal}\n${sftpId}`;
  const current = useRef(endpoint);

  useEffect(() => {
    current.current = endpoint;
    readFor.current.clear();
    setChildren({});
  }, [endpoint]);

  useEffect(() => {
    if (!isLocal && !sftpId) return;
    for (const path of expanded) {
      if (readFor.current.get(path) === reloadKey) continue;
      readFor.current.set(path, reloadKey);
      const land = (list: FileEntry[]) => { if (current.current === endpoint) setChildren((c) => ({ ...c, [path]: list })); };
      listDir(isLocal, sftpId, path).then(land, () => land([]));
    }
  }, [isLocal, sftpId, endpoint, expanded, reloadKey]);

  return children;
}
