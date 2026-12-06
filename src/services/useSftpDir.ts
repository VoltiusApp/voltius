import { interactionWindow, useWorkspaceWindow, type WindowScope } from "@/stores/workspaceWindowScope";
import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import i18n from "@/i18n";
import {
  sftpClose,
  sftpMkdir, sftpRename, sftpDelete, sftpTouch,
} from "@/services/sftp";
import { connectFileBackend } from "@/services/sftpTarget";
import { openingSftpDir, sftpDirKey } from "@/services/sftpLastDir";
import { connectDevice } from "@/services/deviceFiles";
import { useReadOnlyFlips } from "@/services/deviceReadOnly";
import type { MyDevice } from "@/services/myDevices";
import { useConnectionStore } from "@/stores/connectionStore";
import { useEditorStore } from "@/stores/editorStore";
import { type FileEntry, genId } from "@/components/filetransfer/SFTPTypes";
import { useDirListing } from "@/components/filetransfer/useDirListing";
import { joinPath } from "@/components/filetransfer/moveTargetCore";
import { closedPhase, connectErrorPhase, useConnectRetry } from "@/hooks/useConnectRetry";
import { revokedPhase, useConnectionRevoked } from "@/hooks/useConnectionRevoked";
import type { Connection } from "@/types";
import type { BackendErrorCode, ErrorParams } from "@/services/backendErrors";

export type SftpPhase =
  | { tag: "connecting" }
  | { tag: "connected"; sftpId: string; readOnly?: boolean }
  | { tag: "error"; message: string; errorCode?: BackendErrorCode; errorParams?: ErrorParams; final?: boolean };

/** Parent of a POSIX path; "/" stays "/". */
export function parentDir(path: string): string {
  const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length === 0) return "/";
  return "/" + parts.slice(0, -1).join("/");
}

/** Breadcrumb segments for a POSIX path: [{ name, path }], rooted at "/". */
export function breadcrumbs(path: string): { name: string; path: string }[] {
  const parts = path.split("/").filter(Boolean);
  const out = [{ name: "/", path: "/" }];
  let acc = "";
  for (const p of parts) { acc += "/" + p; out.push({ name: p, path: acc }); }
  return out;
}

export type SftpDirTarget = Connection | { device: MyDevice };

const targetKey = (t: SftpDirTarget | undefined) => (t ? sftpDirKey(t) : undefined);

export async function connectTarget(
  target: SftpDirTarget, connectId: string, opts: { interactive?: boolean; background?: boolean; relink?: string; scope?: WindowScope | null } = {},
): Promise<{ sftpId: string; readOnly?: boolean; rttMs?: number }> {
  if ("device" in target) {
    const editor = useEditorStore.forWindow(opts.scope === undefined ? interactionWindow() : opts.scope);
    const opened = await connectDevice(target.device.deviceId, connectId, opts.relink);
    editor.getState().setSftpReadOnly(opened.sftpId, !!opened.readOnly);
    return opened;
  }
  const sftpId = await connectFileBackend(target, connectId, opts.interactive, opts.relink, opts.background);
  useConnectionStore.getState().setLastUsed(target.id).catch(() => {});
  return { sftpId };
}

/** Standalone remote SFTP browser for one Connection: own SSH/SFTP connection, cwd nav,
 *  dir listing, file ops. Remote-only (no local FS). Transfers NOT handled here. */
export function useSftpDir(target: SftpDirTarget | undefined, startDir?: { key: string; path: string }) {
  const scope = useWorkspaceWindow();
  const key = targetKey(target);
  const startRef = useRef(startDir);
  startRef.current = startDir;
  const usedStart = useRef<typeof startDir>(undefined);
  const [phase, setPhase] = useState<SftpPhase>({ tag: "connecting" });
  const [cwd, setCwd] = useState<string>("/");
  const [refreshTick, setRefreshTick] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const sftpIdRef = useRef<string | null>(null);
  const lostRef = useRef<{ key: string | undefined; sftpId: string } | null>(null);
  const refresh = useCallback(() => setRefreshTick((n) => n + 1), []);
  const releaseSftp = (keep?: string) => {
    const id = sftpIdRef.current;
    sftpIdRef.current = null;
    if (id && id !== keep) sftpClose(id).catch(() => {});
  };
  const dropLost = () => {
    if (lostRef.current) sftpClose(lostRef.current.sftpId).catch(() => {});
    lostRef.current = null;
  };
  useEffect(() => dropLost, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Connect once per connection.
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    // Reconnecting into the lost session keeps its id, which open editor docs still point at.
    const lost = lostRef.current;
    const relink = lost && lost.key === key ? lost.sftpId : undefined;
    if (!relink) dropLost();
    setPhase({ tag: "connecting" });
    (async () => {
      try {
        const { sftpId, readOnly } = await connectTarget(target, genId(), { relink, scope });
        if (cancelled) { if (sftpId !== relink) sftpClose(sftpId).catch(() => {}); return; }
        if (relink && sftpId !== relink) sftpClose(relink).catch(() => {});
        lostRef.current = null;
        sftpIdRef.current = sftpId;
        // Each `startDir` is used once, so a later reconnect goes back to the last folder listed.
        const start = startRef.current;
        const wanted = start && start !== usedStart.current && start.key === key ? start.path : undefined;
        usedStart.current = start;
        const { cwd: opening } = await openingSftpDir(sftpId, sftpDirKey(target), wanted);
        if (cancelled) { sftpClose(sftpId).catch(() => {}); return; }
        setCwd(opening);
        setPhase({ tag: "connected", sftpId, readOnly });
      } catch (e) {
        if (!cancelled) setPhase(connectErrorPhase(e));
      }
    })();
    return () => {
      cancelled = true;
      releaseSftp(lostRef.current?.sftpId);
    };
  }, [key, retryTick, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-reconnect on error. Mobile backgrounding (e.g. SAF picker) freezes the
  // process and trips keepalive; retry so the drop self-heals instead of dead-ending.
  const { retrying, reset: resetRetry } = useConnectRetry(phase, () => setRetryTick((n) => n + 1), key);
  const reconnect = useCallback(() => { resetRetry(); setRetryTick((n) => n + 1); }, [resetRetry]);

  useConnectionRevoked(target && !("device" in target) ? target.id : undefined, () => {
    dropLost();
    releaseSftp();
    setPhase(revokedPhase());
  });

  // Detect connection loss.
  useEffect(() => {
    if (phase.tag !== "connected") return;
    const id = phase.sftpId;
    const un = listen<{ code?: BackendErrorCode } | null>(`sftp-closed-${id}`, ({ payload }) => {
      const lost = i18n.t("fileTransfer.page.connectionLost");
      const next: SftpPhase = closedPhase(payload, lost);
      if (sftpIdRef.current === id) lostRef.current = { key, sftpId: id };
      setPhase((p) => (p.tag === "connected" && p.sftpId === id ? next : p));
    });
    return () => { un.then((fn) => fn()); };
  }, [phase, key]);

  const sftpId = phase.tag === "connected" ? phase.sftpId : null;
  const applyReadOnly = useCallback((readOnly: boolean) => {
    setPhase((p) => (p.tag === "connected" && p.sftpId === sftpId ? { ...p, readOnly } : p));
  }, [sftpId]);
  useReadOnlyFlips(sftpId, applyReadOnly);
  const { entries, loading: listing, landedCwd, error: listError, errorCode: listErrorCode } = useDirListing(false, sftpId, cwd, refreshTick, key);
  const navigate = useCallback((p: string) => { setCwd(p); }, []);
  const goUp = useCallback(() => setCwd((c) => parentDir(c)), []);
  const mkdir = useCallback(async (name: string) => {
    if (sftpId) { await sftpMkdir(sftpId, joinPath(cwd, name)); refresh(); }
  }, [sftpId, cwd, refresh]);
  const touch = useCallback(async (name: string) => {
    if (sftpId) { await sftpTouch(sftpId, joinPath(cwd, name)); refresh(); }
  }, [sftpId, cwd, refresh]);
  const rename = useCallback(async (f: FileEntry, newName: string) => {
    if (!sftpId) return;
    await sftpRename(sftpId, f.path, joinPath(parentDir(f.path), newName)); refresh();
  }, [sftpId, refresh]);
  const remove = useCallback(async (f: FileEntry) => {
    if (sftpId) { await sftpDelete(sftpId, f.path); refresh(); }
  }, [sftpId, refresh]);

  const readOnly = phase.tag === "connected" && !!phase.readOnly;
  return { phase, retrying, readOnly, sftpId, cwd, entries, listing, landedCwd, listError, listErrorCode, navigate, goUp, refresh, reconnect, mkdir, touch, rename, remove };
}
