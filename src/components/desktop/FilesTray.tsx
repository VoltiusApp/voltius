import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { reasonTitle } from "@/components/shared/greyed";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { ShareConfirmSheet } from "@/components/mobile/sheets/ShareConfirmSheet";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { baseName, parentDir } from "@/components/filetransfer/moveTargetCore";
import { pickLocalPath } from "@/services/sftp";
import { downloadTempPath } from "@/services/downloads";
import { SHARE_CONFIRM_BYTES, shareStaged, shareStageId } from "@/services/share";
import { appToast } from "@/services/appToast";
import { describeError } from "@/services/backendErrors";
import { isMobilePlatform, usePlatform } from "@/utils/platform";
import { useWindowDocument } from "@/stores/workspaceWindowScope";
import { FILES_ANCHOR, autoFetch, localPathsFor, totalBytes, topLevel, type FileItem, type FileItemStatus, type RemoteFile, type TrayItem, type WrittenPath } from "./remoteFiles";

interface TrayProps {
  listId: number;
  files: RemoteFile[];
  items: Record<number, FileItem>;
  fetchFiles: (indices: number[], dest?: string) => Promise<WrittenPath[]>;
  zipFolder: (listId: number, index: number) => Promise<string>;
  cancelTransfer: (transferId: string) => void;
  dragOut: (index: number, paths: string[]) => Promise<void>;
  onSend: (folder: boolean) => void;
  onClose: () => void;
}

function IconBtn({ icon, title, accent, onClick }: { icon: string; title: string; accent: boolean; onClick: () => void }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} className={`flex items-center justify-center w-7 h-7 rounded-md shrink-0 transition-colors ${accent ? "text-(--t-accent)" : "text-(--t-text-dim)"} hover:bg-(--t-bg-input-hover)`}>
      <Icon icon={icon} width={15} />
    </button>
  );
}

const DRAG_THRESHOLD_PX = 4;

const isBusy = (status: FileItemStatus) => status === "fetching" || status === "zipping";

interface RowProps { item: TrayItem; state: FileItem; phone: boolean; draggable: boolean; onFetch: () => void; onSave: () => void; onCancel: (transferId: string) => void; onDrag: () => void }

function FileRow({ item, state, phone, draggable, onFetch, onSave, onCancel, onDrag }: RowProps) {
  const { t } = useTranslation();
  const { status } = state;
  const busy = isBusy(status);
  const cancellable = busy ? state.transferId : undefined;
  const origin = useRef<{ x: number; y: number } | null>(null);
  const press = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    origin.current = { x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent) => {
    const start = origin.current;
    if (!start) return;
    if ((e.buttons & 1) === 0) {
      origin.current = null;
      return;
    }
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
    origin.current = null;
    onDrag();
  };
  const release = () => {
    origin.current = null;
  };
  const pct = state.total ? Math.min(100, Math.round(((state.transferred ?? 0) / state.total) * 100)) : 0;
  const size = item.bytes === null ? null : formatSize(item.bytes);
  const count = item.fileCount;
  const folderLine = size === null ? t("desktop.files.folderFiles", { count }) : t("desktop.files.folderSize", { count, size });
  const sizeLine = item.isDir ? folderLine : size;
  const detail = phone && item.isDir ? `${sizeLine} · ${t("desktop.files.asZip")}` : sizeLine;
  return (
    <div
      className={`group flex items-center gap-2.5 px-2 py-1.5 rounded-lg ${draggable && !busy ? "cursor-grab" : ""}`}
      {...(draggable ? { onPointerDown: press, onPointerMove: move, onPointerUp: release, onPointerCancel: release } : {})}
    >
      {draggable && <Icon icon="lucide:grip-vertical" width={14} className={`text-(--t-text-dim) opacity-30 ${status === "ready" ? "group-hover:opacity-80" : ""}`} />}
      <Icon icon={item.isDir ? "lucide:folder" : "lucide:file"} width={18} className={item.isDir ? "text-(--t-accent)" : "text-(--t-text-dim)"} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs truncate text-(--t-text-primary)">{item.name}</span>
          <span className="text-xs shrink-0 tabular-nums text-(--t-text-dim)">
            {status === "zipping" ? t("desktop.files.zipping", { pct }) : busy ? `${pct}%` : status === "ready" ? t(draggable ? "desktop.files.readyToDrag" : "desktop.files.ready") : ""}
          </span>
        </div>
        {busy && (
          <div className="mt-1 h-0.5 rounded-full overflow-hidden bg-(--t-border)">
            <div className="h-full rounded-full bg-(--t-accent)" style={{ width: `${pct}%` }} />
          </div>
        )}
        <p className="text-xs text-(--t-text-dim) mt-0.5">{detail}</p>
        {status === "error" && <p className="text-xs mt-0.5 leading-snug text-(--t-status-error)">{state.error}</p>}
      </div>
      {!phone && (status === "idle" || status === "error") && (
        <button type="button" onClick={onFetch} className="h-7 px-2.5 rounded-md text-xs font-semibold bg-(--t-bg-input) hover:bg-(--t-bg-input-hover) text-(--t-text-primary)">
          {t("desktop.files.fetch")}
        </button>
      )}
      {cancellable
        ? <IconBtn icon="lucide:x" title={t("common.action.cancel")} accent={false} onClick={() => onCancel(cancellable)} />
        : <IconBtn icon={phone ? "lucide:share" : "lucide:download"} title={t(phone ? "desktop.files.share" : "desktop.files.saveTo")} accent={phone} onClick={onSave} />}
    </div>
  );
}

export function FilesTray({ listId, files, items, fetchFiles, zipFolder, cancelTransfer, dragOut: startDrag, onSend, onClose }: TrayProps) {
  const { t } = useTranslation();
  const doc = useWindowDocument();
  const platform = usePlatform();
  const phone = isMobilePlatform(platform);
  const draggable = platform !== null && !phone;
  const rootRef = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState<TrayItem[] | null>(null);
  const rows = useMemo(() => topLevel(files), [files]);
  const small = useMemo(() => autoFetch(files), [files]);
  const stateOf = (index: number): FileItem => items[index] ?? { status: "idle" };
  const run = (indices: number[], dest?: string) => void fetchFiles(indices, dest).catch(() => {});

  useEffect(() => {
    if (!small || phone) return;
    const idle = rows.filter((row) => stateOf(row.index).status === "idle").flatMap((row) => row.indices);
    if (idle.length) run(idle);
  }, [listId]);

  useEffect(() => {
    if (phone) return;
    const away = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target && !rootRef.current?.contains(target) && !target.closest(`[${FILES_ANCHOR}]`)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    doc.addEventListener("mousedown", away);
    doc.addEventListener("keydown", key);
    return () => {
      doc.removeEventListener("mousedown", away);
      doc.removeEventListener("keydown", key);
    };
  }, [doc, onClose, phone]);

  const saveTo = async (indices: number[]) => {
    const dir = await pickLocalPath({ directory: true });
    if (dir) run(indices, dir);
  };
  const share = async (picked: TrayItem[], confirmed = false) => {
    const size = totalBytes(picked);
    if (!confirmed && size !== null && size > SHARE_CONFIRM_BYTES) {
      setConfirm(picked);
      return;
    }
    let stage: string;
    let written: WrittenPath[];
    try {
      stage = parentDir(await downloadTempPath(shareStageId(crypto.randomUUID()), "share"));
    } catch (e) {
      appToast("error", describeError(e, t));
      return;
    }
    try {
      written = await fetchFiles(picked.flatMap((row) => row.indices), stage);
    } catch {
      return;
    }
    let found: string[];
    try {
      found = await Promise.all(picked.map((row) => (row.isDir ? zipFolder(listId, row.index) : localPathsFor(row, files, written)[0])));
    } catch {
      return;
    }
    const paths = found.filter(Boolean);
    shareStaged(paths, paths.map(baseName), picked);
  };
  const save = (picked: TrayItem[]) => void (phone ? share(picked) : saveTo(picked.flatMap((row) => row.indices)));
  const send = (folder: boolean) => {
    onSend(folder);
    onClose();
  };
  const dragOut = (row: TrayItem) => {
    const state = stateOf(row.index);
    if (state.status === "ready") {
      if (state.paths?.length) void startDrag(row.index, state.paths);
    } else if (!isBusy(state.status)) run(row.indices);
  };
  const bytes = totalBytes(rows);
  const size = bytes === null ? "" : formatSize(bytes);
  const sized = phone ? t("desktop.files.largeNotePhone", { size }) : t("desktop.files.largeNote", { size });
  const unsized = phone ? t("desktop.files.largeNoteUnsizedPhone") : t("desktop.files.largeNoteUnsized");

  const body = (
    <>
      {!small && (
        <div className="mx-2 mt-1 mb-1.5 flex items-start gap-2 px-2.5 py-2 rounded-lg text-xs bg-[color-mix(in_srgb,var(--t-status-warning)_12%,transparent)] text-(--t-status-warning)">
          <Icon icon="lucide:hard-drive-download" width={14} className="shrink-0 mt-px" />
          <span>{bytes === null ? unsized : sized}</span>
        </div>
      )}
      {rows.length === 0 && <p className="px-3 py-3 text-xs text-(--t-text-dim)">{t("desktop.files.empty")}</p>}
      <div className="flex flex-col">
        {rows.map((row) => (
          <FileRow key={row.index} item={row} state={stateOf(row.index)} phone={phone} draggable={draggable} onFetch={() => run(row.indices)} onSave={() => save([row])} onCancel={cancelTransfer} onDrag={() => dragOut(row)} />
        ))}
      </div>
    </>
  );
  const footer = (
    <div className={`flex items-center gap-2 ${phone ? "px-4 pt-2 pb-3" : "px-3 py-2.5 border-t border-t-(--t-border)"}`}>
      <ToolbarButton icon="lucide:upload" iconSize={16} label={t("desktop.files.sendFiles")} onClick={() => send(false)} className={phone ? "flex-1 justify-center" : "ml-auto"} />
      <ToolbarButton compact icon="lucide:folder-up" iconSize={16} label={t("desktop.files.sendFolder")} {...reasonTitle(phone && t("desktop.files.phoneFilesOnly"))} disabled={phone} onClick={() => send(true)} />
      <ToolbarButton icon={phone ? "lucide:share" : "lucide:download"} iconSize={16} label={t(phone ? "desktop.files.shareAll" : "desktop.files.saveAll")} className={phone ? "flex-1 justify-center" : ""} disabled={rows.length === 0} onClick={() => save(rows)} />
    </div>
  );

  if (phone) {
    return (
      <>
        <BottomSheet title={t("desktop.files.title")} onClose={onClose} footer={footer}>
          <div className="flex flex-col gap-1 px-1 py-1">{body}</div>
        </BottomSheet>
        {confirm && (
          <ShareConfirmSheet bytes={totalBytes(confirm) ?? 0} onClose={() => setConfirm(null)} onShare={() => {
            setConfirm(null);
            void share(confirm, true);
          }} />
        )}
      </>
    );
  }
  return (
    <div ref={rootRef} className="surface-float absolute left-0 top-full mt-1 z-50 flex flex-col w-[23rem]">
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <span className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">{t("desktop.files.title")}</span>
        {rows.length > 0 && <span className="ml-auto text-xs text-(--t-text-dim)">{t("desktop.files.items", { count: rows.length })}</span>}
      </div>
      <div className="px-1 pb-1.5">{body}</div>
      {footer}
    </div>
  );
}
