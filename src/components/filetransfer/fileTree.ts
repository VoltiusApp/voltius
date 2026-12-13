import { useEffect, useRef, useState } from "react";
import type { FileEntry } from "./SFTPTypes";
import { listDir } from "./useDirListing";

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
