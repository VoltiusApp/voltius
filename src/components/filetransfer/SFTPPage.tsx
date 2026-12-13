import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { listen } from "@tauri-apps/api/event";
import { useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { getCurrentWebview, Webview } from "@tauri-apps/api/webview";
import { invoke } from "@/lib/invoke";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { translateSingleOrCount } from "@/i18n/translate";
import {
  sftpClose,
  sftpUploadBatchTar, sftpDownloadBatchTar, sftpTransferBatchTar,
  sftpExists, fsExists, fsCopy,
  sftpRename, sftpDelete, fsRename, fsDelete,
  pickLocalPath, pickLocalPaths,
} from "@/services/sftp";
import { transferItem } from "@/services/sftpTransferCore";
import { runIntraPaneMove } from "./moveService";
import { hitTestDropTarget, setExternalDragHover, clearExternalDragHover } from "./internalDrag";
import { triggerUpload, downloadToLocal, batchLabel, queueAfterConflicts } from "./osDropPipeline";
import { accelFor, tarModeForPair, type TarMode } from "./tarSupport";
import { joinPath } from "./moveTargetCore";
import { useTransferQueueStore } from "@/stores/transferQueueStore";
import { useFileClipboardStore, type FileEndpoint } from "@/stores/fileClipboardStore";
import { buildPasteDeps, executePaste } from "./pasteService";
import { connectTarget } from "@/services/useSftpDir";
import { hostDirTarget, openingLocalDir, openingSftpDir, sftpDirKey } from "@/services/sftpLastDir";
import { endpointOf, hostRefOf, savedPairs, type PairEndpoint, type PairHosts, type SavedPair } from "@/services/sftpPairs";
import { usePlatform } from "@/utils/platform";
import { openPairOn } from "@/services/openPair";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { SavedPairsBar } from "./SavedPairsBar";
import { unsavable } from "./pairGuard";
import { savePair as savePairAs } from "./pairActions";
import { readOnlyTip, refuseReadOnly, useReadOnlyFlips } from "@/services/deviceReadOnly";
import type { BackendErrorCode } from "@/services/backendErrors";
import { hostPresentation } from "./hostPresentation";
import { idToRelease, relinkOf } from "./sideRelink";
import { cancelKnownHostPrompt } from "@/services/knownHosts";
import { cancelAuthPrompt } from "@/services/authPrompt";
import { closedPhase, connectErrorPhase, useConnectRetry } from "@/hooks/useConnectRetry";
import { revokedPhase, useConnectionRevoked } from "@/hooks/useConnectionRevoked";
import {
  type HostChoice, type SidePhase, type FileEntry,
  genId,
} from "./SFTPTypes";
import { SidePane } from "./SidePane";
import { PendingConflictDialog } from "./ConflictDialog";
import { InternalDragGhost } from "./InternalDragGhost";
import { TabDragGhost } from "./editor/TabDragGhost";
import { triggerOsDrop as triggerOsDropPipeline } from "./osDropPipeline";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { findAnyConnection } from "@/stores/connectionStore";
import { useEditorStore } from "@/stores/editorStore";
import { EditorTabStrip } from "./editor/EditorTabStrip";
import { lazyNamed } from "@/utils/lazyNamed";
import { EditorDropOverlay } from "./editor/EditorDropOverlay";
import { isFileOnlyProtocol } from "@/utils/connectionType";
import { PANE_FRAME } from "@/components/shared/paneFrame";
import { reasonTitle } from "@/components/shared/greyed";

const EditorTab = lazyNamed(() => import("./editor/EditorTab"), "EditorTab");
const DiffTab = lazyNamed(() => import("./editor/DiffTab"), "DiffTab");

type Side = "left" | "right";

const pairEnd = (host: HostChoice | null, phase: SidePhase, os: string | null): PairEndpoint | null =>
  host && phase.tag === "connected" ? endpointOf(host, phase.cwd, os) : null;

/** Turn a side's `sftp-closed` event into an error phase that remembers the lost
 *  session, so the reconnect relinks into it and its transfers resume. */
function useConnectionLoss(
  phase: SidePhase,
  setPhase: Dispatch<SetStateAction<SidePhase>>,
  host: HostChoice | null,
) {
  const { t } = useTranslation();
  const sftpId = phase.tag === "connected" ? phase.sftpId : null;
  useEffect(() => {
    if (!sftpId) return;
    const unlisten = listen<{ code?: BackendErrorCode }>(`sftp-closed-${sftpId}`, ({ payload }) => {
      const lost = t("fileTransfer.page.connectionLost");
      const cause = closedPhase(payload, lost);
      setPhase((p) => p.tag === "connected" && p.sftpId === sftpId
        ? { ...cause, host: host ?? undefined, lostSftpId: sftpId }
        : p);
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [sftpId, host, setPhase, t]);
}

function useSideReadOnly(phase: SidePhase, setPhase: Dispatch<SetStateAction<SidePhase>>) {
  const sftpId = phase.tag === "connected" ? phase.sftpId : null;
  const apply = useCallback((readOnly: boolean) => {
    setPhase((p) => p.tag === "connected" && p.sftpId === sftpId ? { ...p, readOnly } : p);
  }, [sftpId, setPhase]);
  useReadOnlyFlips(sftpId, apply);
}

export default function SFTPPage() {
  const scope = useWorkspaceWindow();
  const doc = scope?.document ?? document;
  const { t } = useTranslation();
  const os = usePlatform();
  const sftpPanelOpen = useUIStore((s) => s.sftpPanelOpen);
  const pendingSftpConnectionId = useUIStore((s) => s.pendingSftpConnectionId);
  const clearPendingSftpConnection = useUIStore((s) => s.clearPendingSftpConnection);
  const runTransfer = useTransferQueueStore((s) => s.runTransfer);
  const setPending = useTransferQueueStore((s) => s.setPending);

  const [leftHost, setLeftHost] = useState<HostChoice | null>(null);
  const [leftPhase, setLeftPhase] = useState<SidePhase>({ tag: "picking" });
  const [leftRefresh, setLeftRefresh] = useState(0);

  const [rightHost, setRightHost] = useState<HostChoice | null>(null);
  const [rightPhase, setRightPhase] = useState<SidePhase>({ tag: "picking" });
  const [rightRefresh, setRightRefresh] = useState(0);

  // A side owns at most one connect in flight and one shown session; a connect
  // that is no longer current closes its own session when it lands.
  const currentConnect = useRef<Record<Side, string | null>>({ left: null, right: null });
  const shownSftp = useRef<Record<Side, string | null>>({ left: null, right: null });
  const opening = useRef<Record<Side, string | null>>({ left: null, right: null });

  const releaseSide = useCallback((side: Side, keep?: string) => {
    currentConnect.current[side] = null;
    const openingId = opening.current[side];
    opening.current[side] = null;
    const sftpId = idToRelease(shownSftp.current[side], keep);
    if (sftpId) {
      shownSftp.current[side] = null;
      sftpClose(sftpId).catch(() => {});
    }
    // A certificate prompt nobody can answer any more would hold the connect forever.
    if (openingId) {
      cancelKnownHostPrompt(openingId).catch(() => {});
      cancelAuthPrompt(openingId).catch(() => {});
    }
  }, []);

  useEffect(() => () => { releaseSide("left"); releaseSide("right"); }, [releaseSide]);

  // ── Connect / disconnect ───────────────────────────────────────────────────

  const setPhaseOf = useCallback((side: Side) => (side === "left" ? setLeftPhase : setRightPhase), []);

  const connectSide = useCallback(async (
    host: HostChoice, side: Side,
    { relink, background = false, startDir }: { relink?: string; background?: boolean; startDir?: string } = {},
  ) => {
    releaseSide(side, relink);
    const setPhase = setPhaseOf(side);
    const connectId = genId();
    currentConnect.current[side] = connectId;
    const isCurrent = () => currentConnect.current[side] === connectId;
    setPhase({ tag: "connecting", connectId, host });
    let sftpId: string | null = null;
    let link: Pick<Extract<SidePhase, { tag: "connected" }>, "route" | "rttMs" | "readOnly"> = {};
    try {
      let cwd = "/";
      let home: string | undefined;
      if (host.kind === "local") {
        ({ cwd, home } = await openingLocalDir(host.wslDistro, startDir));
      } else {
        opening.current[side] = connectId;
        const target = hostDirTarget(host);
        try {
          const opened = await connectTarget(target, connectId, { interactive: true, background, relink, scope });
          sftpId = opened.sftpId;
          if (host.kind === "device") link = { route: host.device.route ?? undefined, rttMs: opened.rttMs, readOnly: opened.readOnly };
        } finally {
          if (opening.current[side] === connectId) opening.current[side] = null;
        }
        if (isCurrent()) ({ cwd, home } = await openingSftpDir(sftpId, sftpDirKey(target), startDir));
      }
      if (!isCurrent()) {
        if (sftpId && sftpId !== relink) sftpClose(sftpId).catch(() => {});
        return;
      }
      if (relink && sftpId !== relink) sftpClose(relink).catch(() => {});
      shownSftp.current[side] = sftpId;
      setPhase({ tag: "connected", sftpId, cwd, home, selected: [], ...link });
    } catch (e) {
      if (sftpId && sftpId !== relink) sftpClose(sftpId).catch(() => {});
      if (isCurrent()) setPhase({ ...connectErrorPhase(e), host, lostSftpId: relink });
    }
  }, [setPhaseOf, releaseSide]);

  // Bumped by any hand-made move on a side, so a saved pair's pending folder jump there is dropped.
  const pairJump = useRef<Record<Side, number>>({ left: 0, right: 0 });

  const pickHost = useCallback((side: Side, host: HostChoice, startDir?: string) => {
    pairJump.current[side]++;
    (side === "left" ? setLeftHost : setRightHost)(host);
    void connectSide(host, side, { startDir });
  }, [connectSide]);

  useEffect(() => {
    if (!sftpPanelOpen || !pendingSftpConnectionId) return;
    const conn = findAnyConnection(pendingSftpConnectionId);
    if (!conn) return;
    clearPendingSftpConnection();
    pickHost("left", { kind: "remote", connection: conn });
  }, [sftpPanelOpen, pendingSftpConnectionId, clearPendingSftpConnection, pickHost]);

  const disconnectSide = useCallback((side: Side) => {
    releaseSide(side);
    setPhaseOf(side)({ tag: "picking" });
  }, [setPhaseOf, releaseSide]);

  const navigateSide = (side: Side, cwd: string) => {
    pairJump.current[side]++;
    setPhaseOf(side)((prev) => (prev.tag === "connected" ? { ...prev, cwd, selected: [] } : prev));
  };

  // ── Saved pairs ────────────────────────────────────────────────────────────

  const [renamingPair, setRenamingPair] = useState<string | null>(null);

  const pairRows = useSftpPairsStore((s) => s.rows);
  const pairs = useMemo(() => savedPairs(pairRows), [pairRows]);

  const openPair = useCallback((pair: SavedPair, hosts: PairHosts) => {
    const now = (host: HostChoice | null, phase: SidePhase) => ({
      ref: host && hostRefOf(host),
      sftpId: phase.tag === "connected" ? phase.sftpId : null,
      connected: phase.tag === "connected",
    });
    openPairOn(pair, { left: now(leftHost, leftPhase), right: now(rightHost, rightPhase) }, pairJump.current, {
      connect: (side, path) => pickHost(side, hosts[side], path),
      jump: (side, sftpId, path) => setPhaseOf(side)((p) => (p.tag === "connected" && p.sftpId === sftpId ? { ...p, cwd: path, selected: [] } : p)),
    });
  }, [leftHost, rightHost, leftPhase, rightPhase, pickHost, setPhaseOf]);

  // ── Auto-reconnect on error ────────────────────────────────────────────────

  const reconnectSide = (side: Side, phase: SidePhase) => () => {
    // Nobody asked for a retry: it may fill a code but never asks a sign-in question.
    if (phase.tag === "error" && phase.host) void connectSide(phase.host, side, { relink: relinkOf(phase), background: true });
  };
  useConnectRetry(leftPhase, reconnectSide("left", leftPhase), leftHost);
  useConnectRetry(rightPhase, reconnectSide("right", rightPhase), rightHost);

  // ── Detect remote connection loss via Rust sftp-closed event ──────────────

  const revokedHostId = (host: HostChoice | null) => (host?.kind === "remote" ? host.connection.id : undefined);
  const closeRevokedSide = (side: Side) => () => {
    releaseSide(side);
    setPhaseOf(side)(revokedPhase());
  };
  useConnectionRevoked(revokedHostId(leftHost), closeRevokedSide("left"));
  useConnectionRevoked(revokedHostId(rightHost), closeRevokedSide("right"));

  useConnectionLoss(leftPhase, setLeftPhase, leftHost);
  useConnectionLoss(rightPhase, setRightPhase, rightHost);
  useSideReadOnly(leftPhase, setLeftPhase);
  useSideReadOnly(rightPhase, setRightPhase);

  // ── Transfers ──────────────────────────────────────────────────────────────

  const refuseWrite = useCallback((phase: SidePhase, host: HostChoice | null) => {
    const name = host ? hostPresentation(host, t).name : null;
    return refuseReadOnly(readOnlyTip(t, phase.tag === "connected" && phase.readOnly, name));
  }, [t]);

  const execTransfer = useCallback(async (file: FileEntry, fromSide: "left" | "right", mode: TarMode, targetFolder?: string) => {
    const src     = fromSide === "left" ? leftPhase  : rightPhase;
    const dst     = fromSide === "left" ? rightPhase : leftPhase;
    const srcHost = fromSide === "left" ? leftHost   : rightHost;
    const dstHost = fromSide === "left" ? rightHost  : leftHost;
    const dir: "→" | "←" = fromSide === "left" ? "→" : "←";
    const refreshDst = fromSide === "left" ? () => setRightRefresh((n) => n + 1) : () => setLeftRefresh((n) => n + 1);

    if (src.tag !== "connected" || dst.tag !== "connected") return;

    const dstBase = targetFolder ?? dst.cwd;
    const srcIsLocal = srcHost?.kind === "local";
    const dstIsLocal = dstHost?.kind === "local";

    await runTransfer(file.name, dir, (tid) => transferItem({
      from: srcIsLocal ? "local" : "remote",
      to: dstIsLocal ? "local" : "remote",
      srcSftpId: src.sftpId ?? undefined,
      dstSftpId: dst.sftpId ?? undefined,
      srcPath: file.path,
      dstPath: joinPath(dstBase, file.name),
      isDir: file.isDir,
      useTar: mode === "tar",
      transferId: tid,
    }), refreshDst, accelFor(mode, file.isDir));
  }, [leftPhase, rightPhase, leftHost, rightHost, runTransfer]);

  // Batch-tar path: packs all selected items into one archive per transfer.
  const execBatchTar = useCallback(async (files: FileEntry[], fromSide: "left" | "right", targetFolder?: string) => {
    const src     = fromSide === "left" ? leftPhase  : rightPhase;
    const dst     = fromSide === "left" ? rightPhase : leftPhase;
    const srcHost = fromSide === "left" ? leftHost   : rightHost;
    const dstHost = fromSide === "left" ? rightHost  : leftHost;
    const dir: "→" | "←" = fromSide === "left" ? "→" : "←";
    const refreshDst = fromSide === "left" ? () => setRightRefresh((n) => n + 1) : () => setLeftRefresh((n) => n + 1);

    if (src.tag !== "connected" || dst.tag !== "connected") return;

    const dstBase    = targetFolder ?? dst.cwd;
    const srcIsLocal = srcHost?.kind === "local";
    const dstIsLocal = dstHost?.kind === "local";
    const label      = batchLabel(files);

    if (srcIsLocal && dstIsLocal) {
      for (const file of files) {
        await runTransfer(file.name, dir, (tid) => fsCopy(file.path, joinPath(dstBase, file.name), tid), refreshDst);
      }
    } else if (srcIsLocal && !dstIsLocal && dst.sftpId) {
      await runTransfer(label, dir, (tid) =>
        sftpUploadBatchTar({ sftpId: dst.sftpId!, localPaths: files.map((f) => f.path), remoteDir: dstBase, transferId: tid }), refreshDst, "tar");
    } else if (!srcIsLocal && dstIsLocal && src.sftpId) {
      await runTransfer(label, dir, (tid) =>
        sftpDownloadBatchTar({ sftpId: src.sftpId!, remotePaths: files.map((f) => f.path), localDir: dstBase, transferId: tid }), refreshDst, "tar");
    } else if (!srcIsLocal && !dstIsLocal && src.sftpId && dst.sftpId) {
      await runTransfer(label, dir, (tid) =>
        sftpTransferBatchTar({ srcSftpId: src.sftpId!, srcPaths: files.map((f) => f.path), dstSftpId: dst.sftpId!, dstDir: dstBase, transferId: tid }), refreshDst, "tar");
    }
  }, [leftPhase, rightPhase, leftHost, rightHost, runTransfer]);

  // Batch-tar when tar is usable, else per-file; plain SFTP if any host lacks tar.
  const executeFiles = useCallback(async (files: FileEntry[], fromSide: "left" | "right", targetFolder?: string) => {
    const src = fromSide === "left" ? leftPhase : rightPhase;
    const dst = fromSide === "left" ? rightPhase : leftPhase;
    const srcHost = fromSide === "left" ? leftHost : rightHost;
    const dstHost = fromSide === "left" ? rightHost : leftHost;
    const srcIsLocal = srcHost?.kind === "local";
    const dstIsLocal = dstHost?.kind === "local";
    const srcSftpId = src.tag === "connected" ? src.sftpId : null;
    const dstSftpId = dst.tag === "connected" ? dst.sftpId : null;
    const mode = await tarModeForPair(
      { isLocal: !!srcIsLocal, sftpId: srcSftpId },
      { isLocal: !!dstIsLocal, sftpId: dstSftpId },
    );
    if (mode === "tar" && files.length > 1) {
      await execBatchTar(files, fromSide, targetFolder);
    } else {
      await Promise.all(files.map((file) => execTransfer(file, fromSide, mode, targetFolder)));
    }
  }, [leftPhase, rightPhase, leftHost, rightHost, execBatchTar, execTransfer]);

  const triggerTransfer = useCallback(async (files: FileEntry[], fromSide: "left" | "right", targetFolder?: string) => {
    const dst     = fromSide === "left" ? rightPhase : leftPhase;
    const dstHost = fromSide === "left" ? rightHost  : leftHost;
    if (dst.tag !== "connected" || refuseWrite(dst, dstHost)) return;

    const dstIsLocal = dstHost?.kind === "local";
    const dstBase    = targetFolder ?? dst.cwd;

    await queueAfterConflicts(files, dstBase,
      (p) => (dstIsLocal ? fsExists(p) : sftpExists(dst.sftpId!, p)),
      (picked) => void executeFiles(picked, fromSide, targetFolder));
  }, [leftPhase, rightPhase, leftHost, rightHost, executeFiles, refuseWrite]);

  const transfer = useCallback((direction: "LR" | "RL") => {
    const fromSide = direction === "LR" ? "left" : "right" as const;
    const srcPhase = direction === "LR" ? leftPhase : rightPhase;
    if (srcPhase.tag !== "connected" || srcPhase.selected.length === 0) return;
    void triggerTransfer(srcPhase.selected, fromSide);
  }, [leftPhase, rightPhase, triggerTransfer]);

  // ── OS-originated drops (files dragged from Finder / Explorer) ────────────

  const triggerOsDrop = useCallback(async (paths: string[], dstSide: "left" | "right", targetFolder?: string) => {
    const dst     = dstSide === "left" ? leftPhase  : rightPhase;
    const dstHost = dstSide === "left" ? leftHost   : rightHost;
    const refreshDst = dstSide === "left" ? () => setLeftRefresh((n) => n + 1) : () => setRightRefresh((n) => n + 1);
    if (dst.tag !== "connected" || refuseWrite(dst, dstHost)) return;

    await triggerOsDropPipeline(paths, {
      isLocal: dstHost?.kind === "local",
      sftpId: dst.sftpId,
      cwd: targetFolder ?? dst.cwd,
      onRefresh: refreshDst,
    });
  }, [leftPhase, rightPhase, leftHost, rightHost, refuseWrite]);

  const moveWithin = useCallback(async (files: FileEntry[], targetDir: string, side: "left" | "right") => {
    const phase = side === "left" ? leftPhase : rightPhase;
    const host  = side === "left" ? leftHost  : rightHost;
    if (phase.tag !== "connected" || refuseWrite(phase, host)) return;
    const isLocal = host?.kind === "local";
    const sftpId = phase.sftpId;
    await runIntraPaneMove(files, targetDir, {
      exists: (p) => isLocal ? fsExists(p) : sftpExists(sftpId!, p),
      del:    (p) => isLocal ? fsDelete(p) : sftpDelete(sftpId!, p),
      rename: (from, to) => isLocal ? fsRename(from, to) : sftpRename(sftpId!, from, to),
      setPending,
      onRefresh: side === "left" ? () => setLeftRefresh((n) => n + 1) : () => setRightRefresh((n) => n + 1),
      onError: (m) => alert(m),
    });
  }, [leftPhase, rightPhase, leftHost, rightHost, setPending, refuseWrite]);

  const onPaste = useCallback((dest: FileEndpoint) => {
    const clip = useFileClipboardStore.getState().clipboard;
    if (!clip) return;
    const onLeft = dest.sftpId === (leftPhase.tag === "connected" ? leftPhase.sftpId : null);
    if (onLeft ? refuseWrite(leftPhase, leftHost) : refuseWrite(rightPhase, rightHost)) return;
    const refreshBoth = () => { setLeftRefresh((n) => n + 1); setRightRefresh((n) => n + 1); };
    const deps = buildPasteDeps(clip, dest, {
      runTransfer, setPending, refresh: refreshBoth,
      clearClipboard: useFileClipboardStore.getState().clear,
    });
    void executePaste(clip, dest, deps);
  }, [runTransfer, setPending, leftPhase, rightPhase, leftHost, rightHost, refuseWrite]);

  // Tauri's drag-drop event delivers OS file paths once the user releases over
  // the webview. Position is in physical pixels; elementFromPoint wants CSS
  // pixels, so we scale by devicePixelRatio for hit-testing.
  useEffect(() => {
    let unlistenFn: (() => void) | null = null;
    let cancelled = false;
    (async () => {
      const webview = scope ? await Webview.getByLabel(`terminal-${scope.id}`) : getCurrentWebview();
      if (!webview || cancelled) return;
      const unlisten = await webview.onDragDropEvent((event) => {
        const p = event.payload;
        const dpr = doc.defaultView?.devicePixelRatio || 1;
        if (p.type === "enter" || p.type === "over") {
          const { x, y } = p.position;
          const hit = hitTestDropTarget(x / dpr, y / dpr, null, doc);
          if (hit.side === "left" || hit.side === "right") {
            setExternalDragHover(hit.side, hit.folder);
          }
        } else if (p.type === "drop") {
          clearExternalDragHover();
          const { x, y } = p.position;
          const hit = hitTestDropTarget(x / dpr, y / dpr, null, doc);
          if ((hit.side === "left" || hit.side === "right") && p.paths.length > 0) {
            void triggerOsDrop(p.paths, hit.side, hit.folder ?? undefined);
          }
        } else {
          clearExternalDragHover();
        }
      });
      if (cancelled) unlisten();
      else unlistenFn = unlisten;
    })();
    return () => { cancelled = true; unlistenFn?.(); };
  }, [triggerOsDrop, scope, doc]);

  // ── Local-disk upload / download (independent of the cross-pane transfer) ──
  // Mirrors the SFTP right-panel: "Upload" picks local files into this pane's
  // cwd, "Download" pulls the selected remote files to a chosen local folder.

  const uploadToSide = useCallback(async (side: "left" | "right") => {
    const phase = side === "left" ? leftPhase : rightPhase;
    const host  = side === "left" ? leftHost  : rightHost;
    if (phase.tag !== "connected") return;
    const paths = await pickLocalPaths({ title: t("fileTransfer.page.selectFilesToUpload") });
    if (paths.length === 0) return;
    const items: FileEntry[] = [];
    for (const path of paths) {
      try {
        const isDir = await invoke<boolean | null>("fs_stat", { path });
        if (isDir === null) continue;
        const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
        items.push({ name, path, size: 0, isDir });
      } catch { /* skip */ }
    }
    const refresh = side === "left" ? () => setLeftRefresh((n) => n + 1) : () => setRightRefresh((n) => n + 1);
    await triggerUpload(items, { isLocal: host?.kind === "local", sftpId: phase.sftpId, cwd: phase.cwd, onRefresh: refresh });
  }, [leftPhase, rightPhase, leftHost, rightHost]);

  const downloadFromSide = useCallback(async (side: "left" | "right", files: FileEntry[]) => {
    const phase = side === "left" ? leftPhase : rightPhase;
    const host  = side === "left" ? leftHost  : rightHost;
    if (phase.tag !== "connected" || host?.kind === "local" || !phase.sftpId || files.length === 0) return;
    const dstDir = await pickLocalPath({ directory: true, title: t("fileTransfer.page.downloadToFolder") });
    if (dstDir) await downloadToLocal(files, phase.sftpId, dstDir);
  }, [leftPhase, rightPhase, leftHost, rightHost]);

  // ── Derived state ──────────────────────────────────────────────────────────

  const { connectLocalAt, connectAt } = useSessionStore();

  const makeOpenInTerminal = useCallback((host: HostChoice | null) => {
    if (!host || host.kind === "device" || (host.kind === "remote" && isFileOnlyProtocol(host.connection))) return undefined;
    return (path: string) => {
      if (host.kind === "local") {
        connectLocalAt(path).catch(() => {});
      } else {
        connectAt(host.connection.id, path).catch(() => {});
      }
    };
  }, [connectLocalAt, connectAt]);

  const leftSelected  = leftPhase.tag  === "connected" ? leftPhase.selected  : [];
  const rightSelected = rightPhase.tag === "connected" ? rightPhase.selected : [];
  const canTransferLR = leftSelected.length  > 0 && rightPhase.tag === "connected";
  const canTransferRL = rightSelected.length > 0 && leftPhase.tag  === "connected";
  const transferLRTitle = canTransferLR
    ? translateSingleOrCount(t, "fileTransfer.page.transferLeftToRight", leftSelected.length, leftSelected[0]?.name)
    : t("fileTransfer.page.selectFileLeft");
  const transferRLTitle = canTransferRL
    ? translateSingleOrCount(t, "fileTransfer.page.transferRightToLeft", rightSelected.length, rightSelected[0]?.name)
    : t("fileTransfer.page.selectFileRight");

  const hostLabelFor = (host: HostChoice | null) =>
    host ? hostPresentation(host, t).name : t("fileTransfer.common.remoteFallback");

  const leftEnd = pairEnd(leftHost, leftPhase, os);
  const rightEnd = pairEnd(rightHost, rightPhase, os);
  const shownPair = leftEnd && rightEnd ? { left: leftEnd, right: rightEnd } : null;
  const pairBlock = unsavable(shownPair, pairs);
  const savePair = () => {
    if (!shownPair || pairBlock || !leftHost || !rightHost) return;
    setRenamingPair(savePairAs({ left: leftHost, right: rightHost }, shownPair, t));
  };

  const leftSingleFile  = leftSelected.length  === 1 && !leftSelected[0].isDir  ? leftSelected[0]  : null;
  const rightSingleFile = rightSelected.length === 1 && !rightSelected[0].isDir ? rightSelected[0] : null;
  const canCompare =
    leftPhase.tag === "connected" && !!leftSingleFile &&
    rightPhase.tag === "connected" && !!rightSingleFile;
  const handleCompare = () => {
    if (!canCompare || leftPhase.tag !== "connected" || rightPhase.tag !== "connected") return;
    useEditorStore.getState().openDiff(
      { sftpId: leftPhase.sftpId, path: leftSingleFile!.path, hostLabel: hostLabelFor(leftHost) },
      { sftpId: rightPhase.sftpId, path: rightSingleFile!.path, hostLabel: hostLabelFor(rightHost) },
    );
  };

  const editorTabs = useEditorStore((s) => s.tabs);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const activeTab = editorTabs.find((t) => t.id === activeTabId) ?? null;

  return (
    <div className="flex flex-col h-full bg-(--t-bg-base)">
      <EditorTabStrip />
      {/* Keep every open tab mounted; hide inactive ones so CodeMirror state
          (unsaved edits, scroll, dirty) survives switching tabs. */}
      <div className="relative flex flex-1 min-h-0 flex-col" style={{ display: activeTab !== null ? undefined : "none" }}>
        {editorTabs.map((tab) => (
          <div
            key={tab.id}
            className="flex-1 min-h-0 overflow-hidden"
            style={{ display: tab.id === activeTabId ? undefined : "none" }}
          >
            {tab.kind === "file" ? <EditorTab doc={tab} /> : <DiffTab doc={tab} />}
          </div>
        ))}
        <EditorDropOverlay />
      </div>
      {activeTab === null && <SavedPairsBar shown={shownPair} renaming={renamingPair} onRenaming={setRenamingPair} onOpen={openPair} />}
      <div className={`flex flex-1 min-h-0 gap-3 p-3${activeTab !== null ? " hidden" : ""}`}>
        <div className={`flex-1 min-w-0 ${PANE_FRAME}`}>
          <SidePane
            host={leftHost} phase={leftPhase} refreshTick={leftRefresh}
            onPick={(h) => pickHost("left", h)}
            onNavigate={(p) => navigateSide("left", p)}
            onSelect={(files) => setLeftPhase((prev) => prev.tag === "connected" ? { ...prev, selected: files } : prev)}
            onRefresh={() => setLeftRefresh((n) => n + 1)}
            onChangeHost={() => { disconnectSide("left"); setLeftHost(null); }}
            onReconnect={reconnectSide("left", leftPhase)}
            side="left"
            onDropFiles={(files, fromSide, targetFolder) => { if (fromSide !== "panel") void triggerTransfer(files, fromSide, targetFolder); }}
            onTransferToTarget={(files) => void triggerTransfer(files, "left")}
            canTransferToTarget={rightPhase.tag === "connected"}
            onOpenInTerminal={makeOpenInTerminal(leftHost)}
            selected={leftSelected}
            onUpload={() => void uploadToSide("left")}
            onDownloadFiles={leftHost?.kind === "local" ? undefined : (files) => void downloadFromSide("left", files)}
            onMoveWithin={(files, targetFolder) => void moveWithin(files, targetFolder, "left")}
            onPaste={onPaste}
          />
        </div>

        <div className="flex flex-col items-center justify-center shrink-0 w-10">
          <div className="flex flex-col gap-1.5 p-1.5 rounded-xl border border-(--t-border) bg-(--t-bg-elevated)">
            <TransferBtn icon="lucide:arrow-right" title={transferLRTitle} reason={canTransferLR ? null : transferLRTitle} disabled={!canTransferLR} onClick={() => transfer("LR")} />
            <TransferBtn icon="lucide:arrow-left"  title={transferRLTitle} reason={canTransferRL ? null : transferRLTitle} disabled={!canTransferRL} onClick={() => transfer("RL")} />
            <TransferBtn icon="lucide:diff"        title={canCompare ? t("fileTransfer.page.compareTitle", { leftName: leftSingleFile!.name, rightName: rightSingleFile!.name }) : t("fileTransfer.page.compareHint")} reason={canCompare ? null : t("fileTransfer.page.compareHint")} disabled={!canCompare} onClick={handleCompare} />
            <TransferBtn icon="lucide:bookmark-plus" title={t("fileTransfer.pairs.save")} reason={pairBlock && t(`fileTransfer.pairs.${pairBlock}`)} onClick={savePair} />
          </div>
        </div>

        <div className={`flex-1 min-w-0 ${PANE_FRAME}`}>
          <SidePane
            host={rightHost} phase={rightPhase} refreshTick={rightRefresh}
            onPick={(h) => pickHost("right", h)}
            onNavigate={(p) => navigateSide("right", p)}
            onSelect={(files) => setRightPhase((prev) => prev.tag === "connected" ? { ...prev, selected: files } : prev)}
            onRefresh={() => setRightRefresh((n) => n + 1)}
            onChangeHost={() => { disconnectSide("right"); setRightHost(null); }}
            onReconnect={reconnectSide("right", rightPhase)}
            side="right"
            onDropFiles={(files, fromSide, targetFolder) => { if (fromSide !== "panel") void triggerTransfer(files, fromSide, targetFolder); }}
            onTransferToTarget={(files) => void triggerTransfer(files, "right")}
            canTransferToTarget={leftPhase.tag === "connected"}
            onOpenInTerminal={makeOpenInTerminal(rightHost)}
            selected={rightSelected}
            onUpload={() => void uploadToSide("right")}
            onDownloadFiles={rightHost?.kind === "local" ? undefined : (files) => void downloadFromSide("right", files)}
            onMoveWithin={(files, targetFolder) => void moveWithin(files, targetFolder, "right")}
            onPaste={onPaste}
          />
        </div>
      </div>

      <PendingConflictDialog />

      <InternalDragGhost />
      <TabDragGhost />
    </div>
  );
}

function TransferBtn({ icon, title, reason, disabled = !!reason, onClick }: { icon: string; title: string; reason?: string | null; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      {...reasonTitle(reason, title)}
      className="flex items-center justify-center w-6 h-6 rounded-md transition-all"
      style={{
        background: disabled ? "transparent" : "var(--t-bg-elevated)",
        border: `1px solid ${disabled ? "var(--t-border)" : "var(--t-border-hover)"}`,
        color: disabled ? "var(--t-text-dim)" : "var(--t-accent)",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.4 : 1,
      }}
      onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = "var(--t-bg-card-hover)"; }}
      onMouseLeave={(e) => { if (!disabled) e.currentTarget.style.background = "var(--t-bg-elevated)"; }}
    >
      <Icon icon={icon} width={12} />
    </button>
  );
}
