import { useEffect, useMemo, useRef, useState, Fragment } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useDragSelection } from "@/hooks/useDragSelection";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";
import { DragSelectSurface } from "@/components/shared/DragSelectSurface";
import { COLUMN_LABEL_STYLE, ColumnHeaderBar, LIST_ROW_CLASS, listRowSurface, useListViewport, useRowHover, type Viewport } from "@/components/shared/ListGrid";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import {
  sftpMkdir, sftpTouch, sftpRename, sftpDelete,
  sftpCompress, sftpExtract, sftpCanExec,
  fsMkdir, fsRename, fsDelete, fsTouch, pickLocalPath,
  fsCompress, fsExtract,
} from "@/services/sftp";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { PermissionsDialog } from "./PermissionsDialog";
import { PaneDropOverlay } from "./PaneDropOverlay";
import { canEditPermissions } from "./permissionsModel";
import {
  type FileEntry, type SortCol, type SortDir, type VisibleCols, type ColumnWidths, type FileColumn,
  DEFAULT_VISIBLE_COLS, COLUMN_MIN_WIDTHS, columnGrid, visibleDataColumns,
  formatSize, formatPermissions, formatModified, formatModifiedFull,
} from "./SFTPTypes";
import { autoRefreshIntervalSetting, useSftpSettingsStore } from "@/stores/sftpSettingsStore";
import { looksLikeImage } from "./editor/tabIcon";
import { openEditorFile } from "./editor/openEditorFile";
import { useToggle } from "@/stores/toggleSettingsStore";
import { startInternalDragGesture, useSemanticDragState } from "./internalDrag";
import { resolveTypeAheadIndex, TYPE_AHEAD_RESET_MS } from "./typeAhead";
import { useFileClipboardStore, sameHost, type FileEndpoint } from "@/stores/fileClipboardStore";
import { writeClipboard } from "@/utils/clipboard";
import { copyPathText } from "./copyPathText";
import { parentDir, joinPath, withDriveRootSep } from "./moveTargetCore";
import { useDirListing } from "./useDirListing";
import { useTreeChildren } from "./fileTree";
import { flattenTree } from "./fileTreeCore";
import { compareStrings } from "@/utils/localeFormat";
import { searchMatcher } from "@/utils/search";
import { describeError } from "@/services/backendErrors";
import { refuseReadOnly, useReadOnlyTip } from "@/services/deviceReadOnly";
import { getShortcutHint, matchShortcut } from "@/stores/shortcutStore";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import { reasonTitle } from "@/components/shared/greyed";

// ── SelectionActionsCtx ───────────────────────────────────────────────────────

type SelectionActionsCtx = {
  isLocal: boolean;
  isDevice?: boolean;
  sftpId: string | null;
  hostLabel: string;
  canTransferToTarget: boolean;
  onTransferToTarget?: (files: FileEntry[]) => void;
  onStartRename: (f: FileEntry) => void;
  onDelete: (files: FileEntry[]) => Promise<void>;
  onCompress: (file: FileEntry) => Promise<void>;
  onExtract: (file: FileEntry) => Promise<void>;
  canArchive: boolean;
  readOnlyTip?: string;
  onPermissions?: (files: FileEntry[]) => void;
  onOpenInTerminal?: (path: string) => void;
  onPanelDownload?: (files: FileEntry[]) => void;
  /** Optional override for the Edit action — used by panel embedding to also open the SFTP panel. */
  onEdit?: (path: string) => void;
  setSelection: (ids: string[]) => void;
  onRefresh: () => void;
};

// ── IconBtn ───────────────────────────────────────────────────────────────────

export function IconBtn({ icon, title, onClick, reason, disabled = !!reason }: { icon: string; title: string; onClick: () => void; reason?: string | null; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      {...reasonTitle(reason, title)}
      disabled={disabled}
      className="flex items-center justify-center w-6 h-6 rounded-md shrink-0 transition-colors text-(--t-text-dim) disabled:opacity-35"
      onMouseEnter={(e) => { e.currentTarget.style.background = "var(--t-bg-elevated)"; e.currentTarget.style.color = "var(--t-text-primary)"; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--t-text-dim)"; }}
    >
      <Icon icon={icon} width={13} />
    </button>
  );
}

// ── FilePane ──────────────────────────────────────────────────────────────────

export function FilePane({
  sftpId, isLocal, cwd, homeCwd, hostLabel,
  onNavigate, onSelect, onRefresh, refreshTick, side, onDropFiles, onMoveWithin,
  onTransferToTarget, canTransferToTarget, onChangeHost,
  filter = "", onRegisterMenuOpener, onRegisterViewMenuOpener, onOpenInTerminal,
  initialVisibleCols, onPanelDownload, onPanelUpload, onEdit,
  onPaste, onBack, onForward, readOnly, isDevice, lastDirKey, tree, onTreeView,
}: {
  sftpId: string | null;
  isLocal: boolean;
  isDevice?: boolean;
  lastDirKey?: string;
  cwd: string;
  homeCwd?: string;
  /** Display label for the remote host — shown in editor tab titles. */
  hostLabel?: string;
  onNavigate: (p: string) => void;
  onSelect: (files: FileEntry[]) => void;
  onRefresh: () => void;
  refreshTick: number;
  side: "left" | "right" | "panel";
  onDropFiles: (files: FileEntry[], fromSide: "left" | "right" | "panel", targetFolder?: string) => void;
  onMoveWithin?: (files: FileEntry[], targetFolder: string) => void;
  onTransferToTarget?: (files: FileEntry[]) => void;
  canTransferToTarget?: boolean;
  onChangeHost?: () => void;
  filter?: string;
  onRegisterMenuOpener?: (opener: (anchorEl: HTMLElement) => void) => void;
  onRegisterViewMenuOpener?: (opener: (anchorEl: HTMLElement) => void) => void;
  onOpenInTerminal?: (path: string) => void;
  /** Override the default per-column visibility (used for narrow embeddings). */
  initialVisibleCols?: VisibleCols;
  /** Panel embedding only: download the given remote files to the local disk. */
  onPanelDownload?: (files: FileEntry[]) => void;
  /** Panel embedding only: pick local files and upload them to the current dir. */
  onPanelUpload?: () => void;
  /** Optional override for Edit action (panel embedding: also opens SFTP panel). */
  onEdit?: (path: string) => void;
  onPaste?: (dest: FileEndpoint) => void;
  onBack?: () => void;
  onForward?: () => void;
  canBack?: boolean;
  canForward?: boolean;
  readOnly?: boolean;
  /** Lists folders as a tree: expanded folders show their contents indented below them. */
  tree?: FileTree;
  /** Offers the tree view in the view menu; called to switch it on or off. */
  onTreeView?: () => void;
}) {
  const { t } = useTranslation();
  const resolvedHostLabel = hostLabel ?? t("fileTransfer.common.remoteFallback");
  const readOnlyTip = useReadOnlyTip(readOnly, resolvedHostLabel);
  const [autoRefreshEnabled] = useToggle("sftp-autorefresh");
  const autoRefreshIntervalMs = autoRefreshIntervalSetting.use();

  const [sortCol, setSortCol] = useState<SortCol>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  // Widths live in the store, not local state, so a pane remount (disconnect,
  // host switch) no longer throws them away and both panes stay in step.
  const colWidths = useSftpSettingsStore((s) => s.columnWidths);
  const setColWidths = useSftpSettingsStore((s) => s.setColumnWidths);
  // Column visibility is shared the same way, except for narrow embeddings that
  // force their own set — those stay pane-local so they can't leak to the store.
  const storeVisibleCols = useSftpSettingsStore((s) => s.visibleColumns);
  const setStoreVisibleCols = useSftpSettingsStore((s) => s.setVisibleColumns);
  const [localVisibleCols, setLocalVisibleCols] = useState<VisibleCols>(initialVisibleCols ?? DEFAULT_VISIBLE_COLS);
  const visibleCols = initialVisibleCols ? localVisibleCols : storeVisibleCols;
  const setVisibleCols = initialVisibleCols ? setLocalVisibleCols : setStoreVisibleCols;
  const [viewport, reportViewport] = useListViewport();
  // Persisted + shared across every pane so enabling it once sticks (matches
  // mainstream SFTP clients). Lives in the store, not local state, so it no
  // longer resets on remount/navigation.
  const showHidden = useSftpSettingsStore((s) => s.showHidden);
  const setShowHidden = useSftpSettingsStore((s) => s.setShowHidden);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [viewMenuPos, setViewMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [permissionsFor, setPermissionsFor] = useState<FileEntry[] | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{ title: string; message: string; resolve: (ok: boolean) => void } | null>(null);

  const appConfirm = (title: string, message: string): Promise<boolean> =>
    new Promise((resolve) => setConfirmDialog({ title, message, resolve }));

  useEffect(() => {
    onRegisterMenuOpener?.((el) => {
      const r = el.getBoundingClientRect();
      setMenuPos({ x: Math.max(8, r.right - 202), y: r.bottom + 4 });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onRegisterViewMenuOpener?.((el) => {
      const r = el.getBoundingClientRect();
      setViewMenuPos({ x: Math.max(8, r.right - 180), y: r.bottom + 4 });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState<"folder" | "file" | null>(null);
  const [autoTick, setAutoTick] = useState(0);
  const reloadKey = `${refreshTick}:${autoTick}`;
  const { entries, loading, error, refreshError } = useDirListing(isLocal, sftpId, cwd, reloadKey, lastDirKey);
  const treeChildren = useTreeChildren(isLocal, sftpId, tree?.expanded ?? NO_PATHS, reloadKey);
  const withPermissions = !isLocal || entries.some((e) => e.permissions != null);
  const [canArchive, setCanArchive] = useState(isLocal);
  useEffect(() => {
    setCanArchive(isLocal);
    if (isLocal || !sftpId) return;
    let live = true;
    sftpCanExec(sftpId).then((ok) => { if (live) setCanArchive(ok); }, () => {});
    return () => { live = false; };
  }, [isLocal, sftpId]);
  const focusIndex = useRef<number>(-1);
  const paneRef = useRef<HTMLDivElement>(null);
  // Type-ahead ("type to select") search state — refs, not state, so keystrokes
  // don't re-render. The scroll bridge is set by VirtualFileList each render.
  const typeAheadBufferRef = useRef("");
  const typeAheadTimeRef = useRef(0);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);

  // Drag-drop state from the pointer-driven drag controller. The pane shows
  // its overlay when a drag from the OTHER side is currently hovering over us.
  const dragSemantic = useSemanticDragState();
  const hoveringThisPane = !!dragSemantic && dragSemantic.hoverSide === side;
  // Full-pane "Drop to transfer" overlay is cross-pane only; the per-folder
  // highlight also fires for same-pane move targets.
  const isCrossPaneDrop = hoveringThisPane && dragSemantic!.side !== side;
  const dropFolderPath = hoveringThisPane ? dragSemantic!.hoverFolder : null;

  useEffect(() => {
    if (!autoRefreshEnabled) return;
    const id = setInterval(() => setAutoTick((n) => n + 1), autoRefreshIntervalMs);
    return () => clearInterval(id);
  }, [autoRefreshEnabled, autoRefreshIntervalMs]);

  const matchesFilter = searchMatcher(filter);
  const arrange = (list: FileEntry[]) => list
    .filter((f) => showHidden || !f.name.startsWith("."))
    .filter((f) => matchesFilter(f.name))
    .sort((a, b) => {
      const dir = sortDir === "asc" ? 1 : -1;
      // dirs always float to top regardless of sort col
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (sortCol === "size")        return dir * ((a.size ?? 0) - (b.size ?? 0));
      if (sortCol === "modified")    return dir * ((a.modified ?? 0) - (b.modified ?? 0));
      if (sortCol === "permissions") return dir * ((a.permissions ?? 0) - (b.permissions ?? 0));
      return dir * compareStrings(a.name, b.name);
    });
  const { rows: visibleEntries, depthOf } = tree
    ? flattenTree(arrange(entries), treeChildren, new Set(tree.expanded), arrange)
    : { rows: arrange(entries), depthOf: undefined };
  const knownEntries = useMemo(() => [...entries, ...Object.values(treeChildren).flat()], [entries, treeChildren]);
  const entryIds = visibleEntries.map((f) => f.path);
  const { selectedIdSet, selectionAreaRef, itemAreaRef, dragBox, handleItemSelect, handleSelectionAreaMouseDown, setSelection } =
    useDragSelection(entryIds);

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    onSelectRef.current(knownEntries.filter((f) => selectedIdSet.has(f.path)));
  }, [selectedIdSet, knownEntries]);

  const parentPath = parentDir(cwd) || null;
  const goUp = () => { if (parentPath) onNavigate(parentPath); };

  const handleMkdir = () => { if (!readOnlyTip) setCreating("folder"); };
  const handleNewFile = () => { if (!readOnlyTip) setCreating("file"); };

  const commitCreate = async (name: string) => {
    const kind = creating;
    setCreating(null);
    if (!name.trim()) return;
    const fullPath = joinPath(cwd, name.trim());
    try {
      if (kind === "folder") { if (isLocal) await fsMkdir(fullPath); else if (sftpId) await sftpMkdir(sftpId, fullPath); }
      else if (isLocal) await fsTouch(fullPath);
      else if (sftpId) await sftpTouch(sftpId, fullPath);
      onRefresh();
    } catch (e) { alert(describeError(e, t)); }
  };

  const selectedEntries = visibleEntries.filter((f) => selectedIdSet.has(f.path));

  const thisEndpoint: FileEndpoint = { isLocal, sftpId, cwd };
  const clipboard = useFileClipboardStore((s) => s.clipboard);
  const setClipboard = useFileClipboardStore((s) => s.set);
  const clearClipboard = useFileClipboardStore((s) => s.clear);
  const cutPathSet =
    clipboard?.mode === "cut" && sameHost(clipboard.source, thisEndpoint)
      ? new Set(clipboard.items.map((i) => i.path))
      : null;

  const handleDelete = async (files: FileEntry[]) => {
    if (files.length === 0) return;
    if (refuseReadOnly(readOnlyTip)) return;
    if (!isLocal && !sftpId) return;
    const title = t("fileTransfer.pane.confirmDelete.title");
    const msg = files.length === 1
      ? t("fileTransfer.pane.confirmDelete.messageSingle", { name: files[0].name })
      : t("fileTransfer.pane.confirmDelete.messageMulti", { count: files.length });
    const ok = await appConfirm(title, msg);
    if (!ok) return;
    try {
      for (const f of files) {
        if (isLocal) { await fsDelete(f.path); }
        else { await sftpDelete(sftpId!, f.path); }
      }
      setSelection([]);
      onRefresh();
    } catch (e) { alert(describeError(e, t)); }
  };

  const startRename = (f: FileEntry) => { if (!refuseReadOnly(readOnlyTip)) setRenaming(f.path); };
  const commitRename = async (f: FileEntry, name: string) => {
    if (!name || name === f.name) { setRenaming(null); return; }
    if (!isLocal && !sftpId) { setRenaming(null); return; }
    const newPath = joinPath(parentDir(f.path), name);
    try {
      if (isLocal) { await fsRename(f.path, newPath); }
      else { await sftpRename(sftpId!, f.path, newPath); }
      onRefresh();
    } catch (e) { alert(describeError(e, t)); }
    setRenaming(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (confirmDialog) return;
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if ((e.ctrlKey || e.metaKey) && e.key === "a") {
      e.preventDefault();
      setSelection(entryIds);
      focusIndex.current = visibleEntries.length - 1;
      return;
    }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.altKey) {
      e.preventDefault();
      const current = focusIndex.current;
      const next = e.key === "ArrowDown" ? Math.min(current + 1, visibleEntries.length - 1) : Math.max(current - 1, 0);
      if (next < 0 || next >= visibleEntries.length) return;
      focusIndex.current = next;
      if (e.shiftKey) {
        const anchor = current === -1 ? next : current;
        setSelection(entryIds.slice(Math.min(anchor, next), Math.max(anchor, next) + 1));
      } else {
        setSelection([entryIds[next]]);
      }
      scrollToIndexRef.current?.(next);
      return;
    }
    if (e.key === "Enter" && selectedEntries.length === 1 && selectedEntries[0].isDir) {
      onNavigate(selectedEntries[0].path);
      return;
    }
    // Navigation keys (Explorer parity).
    if (e.key === "Backspace") { e.preventDefault(); goUp(); return; }
    if (e.altKey && e.key === "ArrowUp") { e.preventDefault(); goUp(); return; }
    if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); onBack?.(); return; }
    if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); onForward?.(); return; }
    if (e.key === "F5") { e.preventDefault(); onRefresh(); return; }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const target = e.key === "Home" ? 0 : visibleEntries.length - 1;
      if (target < 0) return;
      const prev = focusIndex.current;
      focusIndex.current = target;
      if (e.shiftKey) {
        const anchor = prev === -1 ? target : prev;
        setSelection(entryIds.slice(Math.min(anchor, target), Math.max(anchor, target) + 1));
      } else {
        setSelection([entryIds[target]]);
      }
      scrollToIndexRef.current?.(target);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (selectedEntries.length > 0) setSelection([]);
      else if (clipboard?.mode === "cut") clearClipboard();
      return;
    }
    // Clipboard.
    if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "x") && selectedEntries.length > 0) {
      e.preventDefault();
      setClipboard({ items: selectedEntries, source: thisEndpoint, mode: e.key === "x" ? "cut" : "copy" });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "v") {
      e.preventDefault();
      onPaste?.(thisEndpoint);
      return;
    }
    if (selectedEntries.length > 0) {
      if (matchShortcut("rename", e.nativeEvent) && selectedEntries.length === 1) { startRename(selectedEntries[0]); return; }
      if (e.key === "Delete") { void handleDelete(selectedEntries); return; }
    }
    // Type-ahead: a single printable char (no modifiers) selects the first entry
    // whose name starts with the accumulated buffer; the same char repeated
    // cycles through matches.
    if (e.key.length === 1) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const now = Date.now();
      const withinWindow = now - typeAheadTimeRef.current <= TYPE_AHEAD_RESET_MS;
      typeAheadTimeRef.current = now;
      const buffer = (withinWindow ? typeAheadBufferRef.current : "") + e.key;
      typeAheadBufferRef.current = buffer;
      const lead = buffer[0].toLowerCase();
      const isRepeat = buffer.length > 1 && [...buffer].every((c) => c.toLowerCase() === lead);
      const target = resolveTypeAheadIndex(visibleEntries.map((f) => f.name), buffer, focusIndex.current, isRepeat);
      if (target >= 0) {
        e.preventDefault();
        focusIndex.current = target;
        setSelection([entryIds[target]]);
        scrollToIndexRef.current?.(target);
      }
    }
  };

  const handleCompress = async (file: FileEntry) => {
    if (refuseReadOnly(readOnlyTip)) return;
    const archivePath = joinPath(parentDir(file.path), `${file.name}.tar.gz`);
    try {
      if (isLocal) await fsCompress(file.path, archivePath);
      else if (sftpId) await sftpCompress(sftpId, file.path, archivePath);
      onRefresh();
    } catch (e) { alert(describeError(e, t)); }
  };

  const handleExtract = async (file: FileEntry) => {
    if (refuseReadOnly(readOnlyTip)) return;
    const baseName = file.name.replace(/\.(tar\.gz|tgz)$/i, "");
    const destDir = joinPath(parentDir(file.path), baseName);
    try {
      if (isLocal) await fsExtract(file.path, destDir);
      else if (sftpId) await sftpExtract(sftpId, file.path, destDir);
      onRefresh();
    } catch (e) { alert(describeError(e, t)); }
  };

  const handlePickLocal = async () => {
    const path = await pickLocalPath({ directory: true, title: t("fileTransfer.pane.toolbar.selectFolder") });
    if (path) onNavigate(path);
  };

  const handleGoHome = () => {
    if (homeCwd) onNavigate(homeCwd);
  };

  const selectionActionsCtx: SelectionActionsCtx = {
    isLocal, isDevice, sftpId, hostLabel: resolvedHostLabel, canTransferToTarget: canTransferToTarget ?? false,
    onTransferToTarget, onStartRename: startRename, onDelete: handleDelete,
    onCompress: handleCompress, onExtract: handleExtract, canArchive, readOnlyTip,
    onPermissions: isLocal || sftpId ? setPermissionsFor : undefined,
    onOpenInTerminal, onPanelDownload, onEdit, setSelection, onRefresh,
  };

  // The pointer-driven drag controller invokes this when a drop is committed
  // on this pane. Hand off to the SFTPPage's transfer pipeline.
  const handleInternalDrop = (files: FileEntry[], fromSide: "left" | "right" | "panel", targetFolder?: string) => {
    onDropFiles(files, fromSide, targetFolder);
  };

  return (
    <div
      ref={paneRef}
      className="flex flex-col h-full min-w-0 relative"
      onKeyDown={handleKeyDown}
      // Empty-area mousedown calls preventDefault() (drag-select), which
      // suppresses the browser's default focus, so keyboard nav wouldn't fire
      // until a row was clicked. Focus the pane explicitly to restore it.
      onMouseDown={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest("input, textarea, [contenteditable='true']")) return;
        paneRef.current?.focus();
      }}
      tabIndex={-1}
      data-drop-side={side}
    >
      {isCrossPaneDrop && <PaneDropOverlay />}

      {/* Path bar */}
      <div className="flex items-center gap-1.5 px-2 py-2 shrink-0 border-b border-b-(--t-border) bg-(--t-bg-elevated)">
        <span
          {...(parentPath ? { "data-drop-folder": parentPath } : {})}
          className="rounded-md"
          style={dropFolderPath != null && parentPath != null && dropFolderPath === parentPath
            ? { background: "color-mix(in srgb, var(--t-accent) 35%, transparent)", boxShadow: "0 0 0 1px color-mix(in srgb, var(--t-accent) 70%, transparent)" }
            : undefined}
        >
          <IconBtn icon="lucide:arrow-up" title={t("fileTransfer.pane.toolbar.parentDirectory")} onClick={goUp} />
        </span>
        <IconBtn icon="lucide:house" title={t("fileTransfer.pane.toolbar.homeDirectory")} onClick={handleGoHome} />
        <div className="flex-1 flex items-center min-w-0 px-1.5 rounded-md">
          <PathBreadcrumb cwd={cwd} isLocal={isLocal} onNavigate={onNavigate} dropFolderPath={dropFolderPath} />
          {isLocal && <IconBtn icon="lucide:folder-open" title={t("fileTransfer.pane.toolbar.browse")} onClick={handlePickLocal} />}
        </div>
        <IconBtn icon="lucide:folder-plus" title={t("fileTransfer.pane.toolbar.newFolder")} onClick={handleMkdir} reason={readOnlyTip} />
        <IconBtn icon="lucide:file-plus" title={t("fileTransfer.pane.toolbar.newFile")} onClick={handleNewFile} reason={readOnlyTip} />
        <IconBtn icon="lucide:refresh-cw" title={t("fileTransfer.pane.toolbar.refresh")} onClick={onRefresh} />
      </div>

      {refreshError && (
        <div className="shrink-0 px-3 py-1 text-xs truncate text-(--t-status-error) border-b border-(--t-border)" title={refreshError}>
          {t("fileTransfer.pane.refreshFailed", { reason: refreshError })}
        </div>
      )}

      <ColumnHeaders
        sortCol={sortCol} sortDir={sortDir} withPermissions={withPermissions} colWidths={colWidths} visibleCols={visibleCols}
        viewport={viewport}
        onSort={(col) => { if (col === sortCol) setSortDir((d) => d === "asc" ? "desc" : "asc"); else { setSortCol(col); setSortDir("asc"); } }}
        onResize={(col, w) => setColWidths((prev) => ({ ...prev, [col]: w }))}
      />

      <DragSelectSurface selectionAreaRef={selectionAreaRef} onMouseDown={handleSelectionAreaMouseDown} dragBox={dragBox} className="flex-1 overflow-hidden"
        onContextMenu={(e) => { e.preventDefault(); setSelection([]); setMenuPos({ x: e.clientX, y: e.clientY }); }}>
        <VirtualFileList
          entries={visibleEntries} loading={loading} error={error} tree={tree} depthOf={depthOf}
          renaming={renaming} creating={creating}
          onCommitCreate={commitCreate}
          onCancelCreate={() => setCreating(null)}
          selectedIdSet={selectedIdSet} dropFolderPath={dropFolderPath}
          focusIndex={focusIndex} itemAreaRef={itemAreaRef} scrollToIndexRef={scrollToIndexRef}
          cutPathSet={cutPathSet}
          side={side} withPermissions={withPermissions} selectedEntries={selectedEntries}
          colWidths={colWidths} visibleCols={visibleCols}
          onViewport={reportViewport}
          onCommitRename={commitRename} onCancelRename={() => setRenaming(null)}
          onItemSelect={handleItemSelect}
          onNavigate={onNavigate} onSetSelection={setSelection}
          onInternalDrop={handleInternalDrop}
          onMoveWithin={readOnlyTip ? undefined : onMoveWithin}
          selectionActionsCtx={selectionActionsCtx}
        />
      </DragSelectSurface>

      {selectedIdSet.size > 1 && (
        <div className="flex items-center gap-2 px-3 py-1 shrink-0 border-t border-(--t-border) bg-(--t-bg-elevated)">
          <Icon icon="lucide:square-check-big" width={11} className="text-(--t-accent) shrink-0" />
          <span className="text-xs text-(--t-text-secondary)">
            {t("fileTransfer.pane.selection.selected", { count: selectedIdSet.size })}
            {selectedEntries.some((f) => !f.isDir) && (
              <span className="text-(--t-text-dim)"> · {formatSize(selectedEntries.filter((f) => !f.isDir).reduce((acc, f) => acc + f.size, 0))}</span>
            )}
          </span>
          <button
            className="ml-auto text-xs text-(--t-text-dim) transition-colors px-1.5 py-0.5 rounded-sm"
            style={{ background: "transparent" }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "var(--t-bg-card-hover)"; e.currentTarget.style.color = "var(--t-text-secondary)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--t-text-dim)"; }}
            onClick={() => setSelection([])}
          >
            {t("fileTransfer.pane.selection.clear")}
          </button>
        </div>
      )}

      {menuPos && (
        <ContextMenu
          pos={menuPos}
          onClose={() => setMenuPos(null)}
          items={buildPaneMenuItems({
            selectedEntries, entryIds,
            selectionActionsCtx,
            handleMkdir, handleNewFile, setSelection, onChangeHost, cwd,
            onPanelUpload, readOnlyTip, t,
          })}
        />
      )}
      {viewMenuPos && (
        <ContextMenu
          pos={viewMenuPos}
          onClose={() => setViewMenuPos(null)}
          items={buildViewMenuItems({ showHidden, setShowHidden, visibleCols, setVisibleCols, withPermissions, t, tree: !!tree, onTreeView })}
        />
      )}
      {confirmDialog && (
        <ConfirmModal
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={t("common.action.delete")}
          onConfirm={() => { const r = confirmDialog.resolve; setConfirmDialog(null); r(true); }}
          onCancel={() => { const r = confirmDialog.resolve; setConfirmDialog(null); r(false); }}
        />
      )}
      {permissionsFor && (isLocal || sftpId) && (
        <PermissionsDialog
          sftpId={isLocal ? null : sftpId}
          files={permissionsFor}
          onClose={() => setPermissionsFor(null)}
          onApplied={() => { setPermissionsFor(null); onRefresh(); }}
        />
      )}

    </div>
  );
}

// ── buildSelectionActions ─────────────────────────────────────────────────────
// Open an editable (non-directory) file in the CodeMirror editor — local
// (sftpId null) or remote. Shared by the right-click "Edit" action and
// double-click. Returns whether the file was openable (directories are not).
export function openFileForEdit(
  file: FileEntry,
  ctx: Pick<SelectionActionsCtx, "isLocal" | "sftpId" | "hostLabel" | "onEdit" | "readOnlyTip">,
): boolean {
  if (file.isDir) return false;
  if (!ctx.isLocal && !ctx.sftpId) return false;
  if (ctx.onEdit) ctx.onEdit(file.path);
  else openEditorFile({ sftpId: ctx.isLocal ? null : ctx.sftpId, path: file.path, hostLabel: ctx.hostLabel, readOnly: !!ctx.readOnlyTip });
  return true;
}

// Single source of truth for file-level actions. Used by both the per-item
// right-click context menu and the pane ellipsis menu.

export function buildSelectionActions(files: FileEntry[], ctx: SelectionActionsCtx, t: TFunction): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  const single = files.length === 1 ? files[0] : null;

  // Download (panel embedding only — remote → local disk)
  if (ctx.onPanelDownload && files.length > 0) {
    items.push({ label: t("fileTransfer.pane.menu.download", { count: files.length }), icon: "lucide:download", onClick: () => ctx.onPanelDownload!(files) });
  }

  // Transfer
  if (ctx.canTransferToTarget && files.length > 0) {
    items.push({ label: t("fileTransfer.pane.menu.copyToTarget", { count: files.length }), icon: "lucide:copy", onClick: () => ctx.onTransferToTarget?.(files) });
    if (!ctx.isLocal && ctx.sftpId) {
      const sid = ctx.sftpId;
      items.push({
        label: t("fileTransfer.pane.menu.moveToTarget", { count: files.length }), icon: "lucide:scissors", disabledReason: ctx.readOnlyTip,
        onClick: async () => {
          ctx.onTransferToTarget?.(files);
          for (const f of files) await sftpDelete(sid, f.path).catch(() => {});
          ctx.setSelection([]);
          ctx.onRefresh();
        },
      });
    }
  }

  // Edit (single non-dir file — local or remote)
  if (single && !single.isDir && (ctx.isLocal || ctx.sftpId)) {
    items.push({
      label: t("common.action.edit"),
      icon: "lucide:pencil",
      onClick: () => { openFileForEdit(single, ctx); },
    });
  }

  // Copy path (single or multi — one path per line; local or remote)
  if (files.length > 0) {
    items.push({
      label: t("fileTransfer.pane.menu.copyPath", { count: files.length }),
      icon: "lucide:clipboard",
      onClick: () => { void writeClipboard(copyPathText(files)); },
      divider: true,
    });
  }

  // Rename / Delete
  if (single) items.push({ label: t("common.action.rename"), icon: "lucide:text-cursor-input", onClick: () => ctx.onStartRename(single), shortcut: getShortcutHint("rename"), disabledReason: ctx.readOnlyTip });
  if (ctx.onPermissions && !ctx.isDevice && canEditPermissions(files)) {
    items.push({ label: t("fileTransfer.pane.menu.permissions"), icon: "lucide:key-round", onClick: () => ctx.onPermissions!(files), disabledReason: ctx.readOnlyTip });
  }
  if (files.length > 0) {
    items.push({
      label: t("fileTransfer.pane.menu.delete", { count: files.length }),
      icon: "lucide:trash-2", onClick: () => void ctx.onDelete(files), danger: true, disabledReason: ctx.readOnlyTip,
    });
  }

  // Archive (single file only)
  if (single && ctx.canArchive) {
    items.push({ label: t("fileTransfer.pane.menu.compress"), icon: "lucide:archive", onClick: () => ctx.onCompress(single), divider: true, disabledReason: ctx.readOnlyTip });
    if (!single.isDir && /\.(tar\.gz|tgz)$/i.test(single.name)) {
      items.push({ label: t("fileTransfer.pane.menu.extractHere"), icon: "lucide:package-open", onClick: () => ctx.onExtract(single), disabledReason: ctx.readOnlyTip });
    }
  }

  // Terminal (single dir only)
  if (ctx.onOpenInTerminal && single?.isDir) {
    items.push({ label: t("fileTransfer.pane.menu.openInTerminal"), icon: "lucide:terminal", onClick: () => ctx.onOpenInTerminal!(single.path) });
  }

  return items;
}

// ── Pane menu ─────────────────────────────────────────────────────────────────

function buildViewMenuItems(ctx: {
  showHidden: boolean; setShowHidden: (v: boolean) => void;
  visibleCols: VisibleCols; setVisibleCols: React.Dispatch<React.SetStateAction<VisibleCols>>;
  withPermissions: boolean;
  t: TFunction;
  tree: boolean; onTreeView?: () => void;
}): ContextMenuItem[] {
  const { showHidden, setShowHidden, visibleCols, setVisibleCols, withPermissions, t, tree, onTreeView } = ctx;
  const items: ContextMenuItem[] = [];
  if (onTreeView) items.push({ label: t("fileTransfer.pane.menu.treeView"), icon: tree ? "lucide:square-check-big" : "lucide:square", onClick: onTreeView });
  items.push({ label: showHidden ? t("fileTransfer.pane.menu.hideHiddenFiles") : t("fileTransfer.pane.menu.showHiddenFiles"), icon: showHidden ? "lucide:eye" : "lucide:eye-off", onClick: () => setShowHidden(!showHidden) });
  items.push({ label: t("fileTransfer.pane.menu.sizeColumn"),        icon: visibleCols.size        ? "lucide:square-check-big" : "lucide:square", onClick: () => setVisibleCols((v) => ({ ...v, size:        !v.size        })) });
  items.push({ label: t("fileTransfer.pane.menu.dateColumn"),        icon: visibleCols.modified    ? "lucide:square-check-big" : "lucide:square", onClick: () => setVisibleCols((v) => ({ ...v, modified:    !v.modified    })) });
  if (withPermissions) items.push({ label: t("fileTransfer.pane.menu.permissionsColumn"), icon: visibleCols.permissions ? "lucide:square-check-big" : "lucide:square", onClick: () => setVisibleCols((v) => ({ ...v, permissions: !v.permissions })) });
  return items;
}

function buildPaneMenuItems(ctx: {
  selectedEntries: FileEntry[]; entryIds: string[];
  selectionActionsCtx: SelectionActionsCtx;
  handleMkdir: () => void;
  handleNewFile: () => void;
  setSelection: (ids: string[]) => void;
  onChangeHost?: () => void;
  cwd: string;
  onPanelUpload?: () => void;
  readOnlyTip?: string;
  t: TFunction;
}): ContextMenuItem[] {
  const { selectedEntries, entryIds, selectionActionsCtx,
    handleMkdir, handleNewFile, setSelection, onChangeHost, cwd, onPanelUpload, readOnlyTip, t } = ctx;
  const sel = selectedEntries;
  const items: ContextMenuItem[] = [];

  // ── Upload (panel embedding only — shown when nothing is selected)
  if (onPanelUpload && sel.length === 0) {
    items.push({ label: t("fileTransfer.pane.menu.uploadFiles"), icon: "lucide:upload", onClick: onPanelUpload, disabledReason: readOnlyTip });
  }

  // ── File actions (delegated to shared builder)
  const fileActions = buildSelectionActions(sel, selectionActionsCtx, t);
  if (fileActions.length > 0) { fileActions[0].divider = true; items.push(...fileActions); }

  // ── Directory
  const dirActions: ContextMenuItem[] = [];
  dirActions.push({ label: t("fileTransfer.pane.toolbar.newFolder"), icon: "lucide:folder-plus", onClick: handleMkdir, disabledReason: readOnlyTip });
  dirActions.push({ label: t("fileTransfer.pane.toolbar.newFile"),   icon: "lucide:file-plus",   onClick: handleNewFile, disabledReason: readOnlyTip });
  dirActions.push({ label: t("fileTransfer.pane.menu.selectAll"), icon: "lucide:list-checks", onClick: () => setSelection(entryIds) });
  if (sel.length > 0) dirActions.push({ label: t("fileTransfer.pane.menu.deselect"), icon: "lucide:square", onClick: () => setSelection([]) });
  dirActions[0].divider = true; items.push(...dirActions);

  // ── Terminal for cwd (single-dir case is handled inside buildSelectionActions)
  const { onOpenInTerminal } = selectionActionsCtx;
  if (onOpenInTerminal && !(sel.length === 1 && sel[0].isDir)) {
    items.push({ label: t("fileTransfer.pane.menu.openInTerminal"), icon: "lucide:terminal", onClick: () => onOpenInTerminal(cwd), divider: true });
  }

  // ── Connection
  if (onChangeHost) items.push({ label: t("fileTransfer.pane.menu.disconnect"), icon: "lucide:unplug", onClick: onChangeHost, divider: !onOpenInTerminal || (sel.length === 1 && sel[0].isDir) });

  return items;
}

// ── PathBreadcrumb ────────────────────────────────────────────────────────────

function PathBreadcrumb({ cwd, onNavigate, dropFolderPath }: { cwd: string; isLocal?: boolean; onNavigate: (p: string) => void; dropFolderPath?: string | null }) {
  const [editing, setEditing] = useState(false);
  const [editVal, setEditVal] = useState(cwd);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setEditVal(cwd); setEditing(false); }, [cwd]);

  // Keep current dir visible — scroll to end whenever path changes
  useEffect(() => {
    if (!editing && scrollRef.current) {
      scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
    }
  }, [cwd, editing]);

  const isUnc = cwd.startsWith("\\\\") || cwd.startsWith("//");
  const normalized = cwd.replace(/\\/g, "/");
  const isAbsolute = normalized.startsWith("/");
  const parts = normalized.split("/").filter(Boolean);
  const crumbs = parts.map((label, i) => ({
    label,
    path: isUnc
      ? "\\\\" + parts.slice(0, i + 1).join("\\")
      : withDriveRootSep((isAbsolute ? "/" : "") + parts.slice(0, i + 1).join("/"), "/"),
  }));
  const allCrumbs = isUnc || !isAbsolute ? crumbs : [{ label: "/", path: "/" }, ...crumbs];

  if (editing) {
    return (
      <input
        autoFocus
        value={editVal}
        onChange={(e) => setEditVal(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { onNavigate(editVal); setEditing(false); }
          if (e.key === "Escape") setEditing(false);
        }}
        className="flex-1 text-sm px-2 py-0.5 rounded-md outline-hidden font-mono min-w-0 bg-(--t-bg-elevated) border border-(--t-accent) text-(--t-text-secondary)"
      />
    );
  }

  return (
    <div
      ref={scrollRef}
      className="flex-1 flex items-center gap-0 min-w-0 overflow-x-auto select-none"
      style={{ scrollbarWidth: "none", cursor: "text" }}
      onClick={() => { setEditVal(cwd); setEditing(true); }}
    >
      {allCrumbs.map((crumb, i) => {
        const isLast = i === allCrumbs.length - 1;
        const isRoot = i === 0 && isAbsolute;
        return (
          <Fragment key={crumb.path}>
            {i > 1 && <span className="shrink-0 mx-0.5 text-(--t-text-dim)" style={{ fontSize: "0.8125rem", flexShrink: 0 }}>/</span>}
            <CrumbSegment
              label={isRoot ? "/" : crumb.label}
              isLast={isLast}
              isDropTarget={dropFolderPath != null && dropFolderPath === crumb.path}
              dropPath={crumb.path}
              onClick={(e) => { e.stopPropagation(); if (!isLast) onNavigate(crumb.path); else { setEditVal(cwd); setEditing(true); } }}
            />
          </Fragment>
        );
      })}
    </div>
  );
}

function CrumbSegment({ label, isLast, isDropTarget, dropPath, onClick }: { label: string; isLast: boolean; isDropTarget?: boolean; dropPath?: string; onClick: (e: React.MouseEvent) => void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      data-drop-folder={dropPath}
      className="shrink-0 rounded-sm px-1 py-0.5 font-mono whitespace-nowrap"
      style={{
        fontSize: "0.8125rem",
        fontWeight: isLast ? 500 : 400,
        color: isLast
          ? "var(--t-text-primary)"
          : hovered ? "var(--t-accent)" : "var(--t-text-dim)",
        background: isDropTarget
          ? "color-mix(in srgb, var(--t-accent) 35%, transparent)"
          : hovered
            ? isLast
              ? "color-mix(in srgb, var(--t-text-primary) 6%, transparent)"
              : "color-mix(in srgb, var(--t-accent) 15%, transparent)"
            : "transparent",
        boxShadow: isDropTarget ? "0 0 0 1px color-mix(in srgb, var(--t-accent) 70%, transparent)" : undefined,
        cursor: isLast ? "text" : "pointer",
        transition: "color 0.1s, background 0.1s",
        textDecoration: !isLast && hovered ? "underline" : "none",
        textDecorationColor: "color-mix(in srgb, var(--t-accent) 55%, transparent)",
        textUnderlineOffset: "2px",
      }}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {label}
    </button>
  );
}

// ── ColumnHeaders ─────────────────────────────────────────────────────────────

function ResizeHandle({ column, onWidth }: { column: FileColumn; onWidth: (w: number) => void }) {
  const [hovered, setHovered] = useState(false);
  const { dragging, handlers } = usePointerDrag({
    cursor: "col-resize",
    // Seed from the on-screen width: the name column grows past its stored width to fill the pane.
    begin: (e) => ({ x: e.clientX, width: e.currentTarget.parentElement!.getBoundingClientRect().width }),
    move: (e, start) => onWidth(Math.max(COLUMN_MIN_WIDTHS[column], start.width + (e.clientX - start.x))),
  });
  const isActive = hovered || dragging;

  return (
    <div
      {...handlers}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
      className="absolute inset-y-0 right-0 z-10 flex items-center justify-center"
      style={{
        width: 14,
        marginRight: -7,
        cursor: "col-resize",
        background: "transparent",
      }}
    >
      <div
        className="h-full transition-colors"
        style={{
          width: 2,
          background: isActive ? "var(--t-accent)" : "var(--t-text-dim)",
          opacity: isActive ? 1 : 0.9,
          boxShadow: isActive
            ? "0 0 0 1px color-mix(in srgb, var(--t-accent) 22%, transparent)"
            : "0 0 0 1px color-mix(in srgb, var(--t-bg-card) 70%, transparent)",
        }}
      />
    </div>
  );
}

function ColumnHeaders({ sortCol, sortDir, withPermissions, colWidths, visibleCols, viewport, onSort, onResize }: {
  sortCol: SortCol; sortDir: SortDir; withPermissions: boolean;
  colWidths: ColumnWidths; visibleCols: VisibleCols;
  viewport: Viewport;
  onSort: (col: SortCol) => void;
  onResize: (col: FileColumn, w: number) => void;
}) {
  const { t } = useTranslation();
  const chevron = (col: SortCol) => sortCol === col
    ? <Icon icon={sortDir === "asc" ? "lucide:chevron-up" : "lucide:chevron-down"} width={9} className="shrink-0" style={{ opacity: 0.7 }} />
    : null;

  const dataColumns = visibleDataColumns(withPermissions, visibleCols);
  const { template, minWidth } = columnGrid(withPermissions, visibleCols, colWidths);

  const headerCell = (col: FileColumn, label: string) => {
    const active = sortCol === (col as SortCol);
    const color = () => active ? "var(--t-text-secondary)" : "var(--t-text-dim)";
    // Data columns are inset on both sides (rows carry the same inset) so the
    // label starts where its values do and never touches the resize divider
    // sitting on the column edge — the file-manager convention.
    return (
      <button
        key={col}
        onClick={() => onSort(col as SortCol)}
        className={`relative min-w-0 flex h-full items-center gap-0.5 justify-start transition-colors ${col === "name" ? "" : "px-2"}`}
        style={{ color: color() }}
        onMouseEnter={(e) => { e.currentTarget.style.color = "var(--t-text-secondary)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.color = color(); }}
      >
        <span className="truncate" style={COLUMN_LABEL_STYLE}>{label}</span>
        {chevron(col as SortCol)}
        {dataColumns.length > 0 && <ResizeHandle column={col} onWidth={(w) => onResize(col, w)} />}
      </button>
    );
  };

  return (
    <ColumnHeaderBar template={template} minWidth={minWidth} viewport={viewport}>
      {headerCell("name", t("fileTransfer.pane.columns.name"))}
      {dataColumns.map((col) => headerCell(
        col,
        col === "size" ? t("fileTransfer.pane.columns.size") : col === "modified" ? t("fileTransfer.pane.columns.modified") : t("fileTransfer.pane.columns.permissions"),
      ))}
    </ColumnHeaderBar>
  );
}

function InlineFileNameRow({ isDir, value, placeholder, onCommit, onCancel }: {
  isDir: boolean; value: string; placeholder?: string; onCommit: (name: string) => void; onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2 ml-3 mr-1 px-2 py-1.5 rounded-sm border border-(--t-accent) text-sm text-(--t-text-primary)">
      <Icon icon={isDir ? "lucide:folder" : "lucide:file"} width={15} className="shrink-0" style={{ color: isDir ? FOLDER_ICON_COLOR : "var(--t-text-dim)" }} />
      <InlineNameEditor
        value={value}
        placeholder={placeholder}
        maxLength={255}
        onCommit={onCommit}
        onCancel={onCancel}
        className="flex-1 min-w-0 bg-transparent outline-hidden"
      />
    </div>
  );
}

// ── VirtualFileList ───────────────────────────────────────────────────────────

function VirtualFileList({
  entries, loading, error,
  renaming, creating, onCommitCreate, onCancelCreate,
  selectedIdSet, dropFolderPath,
  focusIndex, itemAreaRef, scrollToIndexRef,
  cutPathSet,
  side, withPermissions, selectedEntries, colWidths, visibleCols, onViewport,
  onCommitRename, onCancelRename,
  onItemSelect, onNavigate, onSetSelection,
  onInternalDrop,
  onMoveWithin,
  selectionActionsCtx, tree, depthOf,
}: {
  tree?: FileTree; depthOf?: Map<string, number>;
  entries: FileEntry[]; loading: boolean; error: string | null;
  renaming: string | null; creating: "folder" | "file" | null;
  onCommitCreate: (name: string) => void; onCancelCreate: () => void;
  selectedIdSet: Set<string>; dropFolderPath: string | null;
  focusIndex: React.MutableRefObject<number>; itemAreaRef: React.RefObject<HTMLDivElement | null>;
  scrollToIndexRef: React.MutableRefObject<((index: number) => void) | null>;
  cutPathSet: Set<string> | null;
  side: "left" | "right" | "panel"; withPermissions: boolean; selectedEntries: FileEntry[]; colWidths: ColumnWidths; visibleCols: VisibleCols;
  onViewport: (el: HTMLElement) => void;
  onCommitRename: (f: FileEntry, name: string) => void; onCancelRename: () => void;
  onItemSelect: (id: string, event: React.MouseEvent<HTMLDivElement>) => void;
  onNavigate: (p: string) => void; onSetSelection: (ids: string[]) => void;
  onInternalDrop: (files: FileEntry[], fromSide: "left" | "right" | "panel", targetFolder?: string) => void;
  onMoveWithin?: (files: FileEntry[], targetFolder: string) => void;
  selectionActionsCtx: SelectionActionsCtx;
}) {
  const { t } = useTranslation();
  const rowVirtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => itemAreaRef.current,
    estimateSize: () => 34,
    overscan: 15,
  });

  // Bridge the virtualizer's scroll to the parent's keydown handler so
  // arrow-key nav and type-ahead can bring the target row into view.
  useEffect(() => {
    scrollToIndexRef.current = (index: number) => rowVirtualizer.scrollToIndex(index, { align: "auto" });
    return () => { scrollToIndexRef.current = null; };
  });

  const reportViewport = () => {
    const el = itemAreaRef.current;
    if (el) onViewport(el);
  };
  // Runs after every render: a column resize, a directory change or a window
  // resize can all make the scrollbar appear or disappear.
  useEffect(reportViewport);

  const inlineCreateRow = creating && (
    <InlineFileNameRow
      isDir={creating === "folder"}
      value=""
      placeholder={creating === "folder" ? t("fileTransfer.pane.placeholder.folderName") : t("fileTransfer.pane.placeholder.fileName")}
      onCommit={onCommitCreate}
      onCancel={onCancelCreate}
    />
  );

  if (loading) {
    return (
      <div ref={itemAreaRef} data-drag-surface="true" className="h-full overflow-y-auto flex items-center justify-center">
        <Icon icon="lucide:loader-circle" className="animate-spin text-(--t-text-dim)" width={16} />
      </div>
    );
  }
  if (error) {
    return (
      <div ref={itemAreaRef} data-drag-surface="true" className="h-full overflow-y-auto px-4 py-3 text-xs text-(--t-status-error)">
        {error}
      </div>
    );
  }
  if (entries.length === 0) {
    return (
      <div ref={itemAreaRef} data-drag-surface="true" className="h-full overflow-y-auto">
        {inlineCreateRow}
        {!creating && (
          <div className="flex items-center justify-center h-16 text-xs text-(--t-text-dim)">{t("fileTransfer.pane.emptyDirectory")}</div>
        )}
      </div>
    );
  }

  return (
    <div ref={itemAreaRef} data-drag-surface="true" className="h-full overflow-y-auto overflow-x-auto" onScroll={reportViewport}>
      {inlineCreateRow}
      <div data-drag-surface="true" className="relative w-full" style={{ height: rowVirtualizer.getTotalSize() }}>
        {rowVirtualizer.getVirtualItems().map((virtualItem) => {
          const file = entries[virtualItem.index];
          const isSelected = selectedIdSet.has(file.path);
          const isDragHover = dropFolderPath === file.path && file.isDir;
          const itemStyle: React.CSSProperties = { position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${virtualItem.start}px)` };

          if (renaming === file.path) {
            return (
              <div key={file.path} style={itemStyle}>
                <InlineFileNameRow isDir={file.isDir} value={file.name} onCommit={(name) => onCommitRename(file, name)} onCancel={onCancelRename} />
              </div>
            );
          }

          const filesToDelete = isSelected && selectedEntries.length > 1 ? selectedEntries : [file];
          const contextActions = buildSelectionActions(filesToDelete, selectionActionsCtx, t);

          return (
            <div
              key={file.path}
              data-drag-surface="true"
              style={itemStyle}
              {...(file.isDir ? { "data-drop-folder": file.path } : {})}
            >
              <FileRow
                file={file}
                isSelected={isSelected}
                depth={depthOf?.get(file.path)}
                expanded={tree?.expanded.includes(file.path)}
                isCut={cutPathSet?.has(file.path) ?? false}
                isDragHover={isDragHover}
                withPermissions={withPermissions}
                colWidths={colWidths}
                visibleCols={visibleCols}
                selectableId={file.path}
                onClick={(e) => {
                  focusIndex.current = virtualItem.index;
                  onItemSelect(file.path, e as React.MouseEvent<HTMLDivElement>);
                  if (tree && file.isDir && e.type === "click" && !e.shiftKey && !e.ctrlKey && !e.metaKey) tree.onToggle(file.path);
                }}
                onDoubleClick={() => { if (file.isDir) onNavigate(file.path); else openFileForEdit(file, selectionActionsCtx); }}
                contextActions={contextActions.length > 0 ? contextActions : undefined}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  // Don't initiate a drag on modifier-clicks (which extend/toggle selection).
                  if (e.shiftKey || e.ctrlKey || e.metaKey) return;
                  const filesToDrag = isSelected && selectedEntries.length > 0 ? selectedEntries : [file];
                  startInternalDragGesture({
                    side,
                    files: filesToDrag,
                    startX: e.clientX,
                    startY: e.clientY,
                    onActivate: () => {
                      if (!isSelected) { onSetSelection([file.path]); focusIndex.current = virtualItem.index; }
                    },
                    onDrop: onInternalDrop,
                    onMoveWithin,
                  });
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── FileRow ───────────────────────────────────────────────────────────────────

export interface FileTree { expanded: readonly string[]; onToggle: (path: string) => void }
const NO_PATHS: readonly string[] = [];
const TREE_INDENT = 14;

function FileRow({ file, isSelected, isCut, isDragHover, withPermissions, colWidths, visibleCols, selectableId, onClick, onDoubleClick, contextActions, onPointerDown, depth, expanded }: {
  depth?: number; expanded?: boolean;
  file: FileEntry; isSelected: boolean; isCut?: boolean; isDragHover?: boolean; withPermissions: boolean; colWidths: ColumnWidths; visibleCols: VisibleCols; selectableId?: string;
  onClick: (e: React.MouseEvent) => void; onDoubleClick: () => void;
  contextActions?: ContextMenuItem[];
  onPointerDown?: (e: React.PointerEvent) => void;
}) {
  const { pos, open, close } = useContextMenu();
  const { hovered, hoverHandlers } = useRowHover();
  const dimColor = isSelected ? "var(--t-text-secondary)" : "var(--t-text-dim)";
  const dataColumns = visibleDataColumns(withPermissions, visibleCols);
  const { template, minWidth } = columnGrid(withPermissions, visibleCols, colWidths);

  return (
    <div
      data-selectable-id={selectableId}
      className={LIST_ROW_CLASS}
      style={{ ...listRowSurface({ selected: isSelected, hovered, dropTarget: isDragHover }), opacity: isCut ? 0.5 : undefined, gridTemplateColumns: template, minWidth }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      {...hoverHandlers}
      onPointerDown={onPointerDown}
      onContextMenu={(e) => { e.stopPropagation(); if (contextActions?.length) { if (!isSelected) onClick(e); open(e); } else { e.preventDefault(); } }}
    >
      {/* Icon and name share the name track so the row's grid matches the header's. */}
      <span className="flex items-center gap-2 min-w-0" style={depth === undefined ? undefined : { paddingLeft: depth * TREE_INDENT }}>
        {depth !== undefined && (file.isDir
          ? <Icon icon={expanded ? "lucide:chevron-down" : "lucide:chevron-right"} width={13} className="shrink-0 -mr-1 text-(--t-text-dim)" />
          : <span className="shrink-0 w-[9px]" />)}
        <Icon
          icon={file.isSymlink ? "lucide:square-arrow-out-up-right" : expanded ? "lucide:folder-open" : file.isDir ? "lucide:folder" : looksLikeImage(file.name) ? "lucide:file-image" : "lucide:file"}
          width={15} className="shrink-0"
          style={{ color: file.isDir ? FOLDER_ICON_COLOR : file.isSymlink ? "var(--t-accent)" : "var(--t-text-dim)" }}
        />
        <span className="text-sm truncate text-(--t-text-primary) min-w-0">{file.name}</span>
      </span>
      {/* Size reads as a number (right-aligned); date and mode read as text and sit under their header label. */}
      {dataColumns.map((col) => (
        <span key={col} className={`text-xs truncate font-mono min-w-0 px-2 ${col === "size" ? "text-right" : "text-left"}`} style={{ color: dimColor }}
          title={col === "modified" && file.modified != null ? formatModifiedFull(file.modified) : undefined}>
          {col === "size" ? (!file.isDir ? formatSize(file.size) : "") : col === "modified" ? (file.modified != null ? formatModified(file.modified) : "") : (file.permissions != null ? formatPermissions(file.permissions) : "")}
        </span>
      ))}
      {pos && contextActions && <ContextMenu items={contextActions} pos={pos} onClose={close} />}
    </div>
  );
}
