import { useEffect, useRef, useState } from "react";
import { sftpListDir, fsListDir, type RemoteFile } from "@/services/sftp";
import type { FileEntry } from "./SFTPTypes";
import { isPlainName } from "./remoteName";
import { backendErrorCode, describeError, type BackendErrorCode } from "@/services/backendErrors";
import i18n from "@/i18n";
import { rememberSftpDir } from "@/services/sftpLastDir";

const toEntry = (f: RemoteFile): FileEntry => ({
  name: f.name, path: f.path, size: f.size, isDir: f.is_dir, modified: f.modified ?? undefined,
  permissions: f.permissions ?? undefined, isSymlink: f.is_symlink,
});

export const listDir = (isLocal: boolean, sftpId: string | null, path: string): Promise<FileEntry[]> => isLocal
  ? fsListDir(path).then((files) => files.map(toEntry))
  // The download guard checks a path's last segment, so a name that is not exactly that segment must not be listed.
  : sftpListDir(sftpId!, path).then((files) => files.filter((f) => isPlainName(f.name, false)).map(toEntry));

/** Listing of `cwd`, re-read whenever `reloadKey` changes; results for a location the pane has left are dropped.
 *  A remote listing that succeeds is remembered under `lastDirKey`. */
export function useDirListing(isLocal: boolean, sftpId: string | null, cwd: string, reloadKey: unknown, lastDirKey?: string) {
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code: BackendErrorCode | null } | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [landedCwd, setLandedCwd] = useState<string | null>(null);
  const shownLocation = useRef<string | null>(null);
  const wantedLocation = useRef<string | null>(null);
  const issued = useRef(0);
  const landed = useRef(0);
  const shownFailed = useRef(false);

  useEffect(() => {
    if (!isLocal && !sftpId) return;
    const location = `${isLocal}\n${sftpId}\n${cwd}`;
    wantedLocation.current = location;
    if (shownLocation.current !== location) { setLoading(true); setError(null); setRefreshError(null); }

    // A reload never cancels the one in flight: on a listing slower than auto-refresh, nothing would ever land.
    const seq = ++issued.current;
    const current = () => wantedLocation.current === location && seq > landed.current;
    const land = () => { landed.current = seq; shownLocation.current = location; setLoading(false); setLandedCwd(cwd); };
    listDir(isLocal, sftpId, cwd)
      .then((e) => {
        if (!current()) return;
        land();
        if (lastDirKey && !isLocal) rememberSftpDir(lastDirKey, cwd);
        shownFailed.current = false;
        setEntries(e);
        setError(null);
        setRefreshError(null);
      })
      .catch((e) => {
        if (!current()) return;
        const message = describeError(e, i18n.t);
        const refreshing = shownLocation.current === location && !shownFailed.current;
        land();
        if (refreshing) {
          setRefreshError(message);
          return;
        }
        shownFailed.current = true;
        setError({ message, code: backendErrorCode(e) });
      });
  }, [isLocal, sftpId, cwd, reloadKey, lastDirKey]);

  useEffect(() => () => { wantedLocation.current = null; }, []);

  return { entries, loading, landedCwd, error: error?.message ?? null, errorCode: error?.code ?? null, refreshError };
}
