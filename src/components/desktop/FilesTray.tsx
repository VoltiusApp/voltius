import { useEffect, useMemo, useRef, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { pickLocalPath } from "@/services/sftp";
import { isMobilePlatform, usePlatform } from "@/utils/platform";
import { useWindowDocument } from "@/stores/workspaceWindowScope";
import { FILES_ANCHOR, autoFetch, totalBytes, topLevel, type FileItem, type RemoteFile, type TrayItem } from "./remoteFiles";

interface TrayProps {
  listId: number;
  files: RemoteFile[];
  items: Record<number, FileItem>;
  fetchFiles: (indices: number[], dest?: string) => Promise<unknown>;
  dragOut: (index: number, paths: string[]) => Promise<void>;
  onSend?: () => void;
  onClose: () => void;
}

function IconBtn({ icon, title, onClick }: { icon: string; title: string; onClick: () => void }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} className="flex items-center justify-center w-7 h-7 rounded-md shrink-0 transition-colors text-(--t-text-dim) hover:bg-(--t-bg-input-hover)">
      <Icon icon={icon} width={15} />
    </button>
  );
}

const DRAG_THRESHOLD_PX = 4;

function FileRow({ item, state, onFetch, onSave, onDrag }: { item: TrayItem; state: FileItem; onFetch: () => void; onSave: () => void; onDrag: () => void }) {
  const { t } = useTranslation();
  const { status } = state;
  const platform = usePlatform();
  const draggable = platform !== null && !isMobilePlatform(platform);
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
  return (
    <div
      className={`group flex items-center gap-2.5 px-2 py-1.5 rounded-lg ${draggable && status !== "fetching" ? "cursor-grab" : ""}`}
      {...(draggable ? { onPointerDown: press, onPointerMove: move, onPointerUp: release, onPointerCancel: release } : {})}
    >
      {draggable && <Icon icon="lucide:grip-vertical" width={14} className={`text-(--t-text-dim) opacity-30 ${status === "ready" ? "group-hover:opacity-80" : ""}`} />}
      <Icon icon={item.isDir ? "lucide:folder" : "lucide:file"} width={18} className={item.isDir ? "text-(--t-accent)" : "text-(--t-text-dim)"} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs truncate text-(--t-text-primary)">{item.name}</span>
          <span className="text-xs shrink-0 tabular-nums text-(--t-text-dim)">
            {status === "fetching" ? `${pct}%` : status === "ready" ? t(draggable ? "desktop.files.readyToDrag" : "desktop.files.ready") : ""}
          </span>
        </div>
        {status === "fetching" && (
          <div className="mt-1 h-0.5 rounded-full overflow-hidden bg-(--t-border)">
            <div className="h-full rounded-full bg-(--t-accent)" style={{ width: `${pct}%` }} />
          </div>
        )}
        <p className="text-xs text-(--t-text-dim) mt-0.5">{sizeLine}</p>
        {status === "error" && <p className="text-xs mt-0.5 leading-snug text-(--t-status-error)">{state.error}</p>}
      </div>
      {(status === "idle" || status === "error") && (
        <button type="button" onClick={onFetch} className="h-7 px-2.5 rounded-md text-xs font-semibold bg-(--t-bg-input) hover:bg-(--t-bg-input-hover) text-(--t-text-primary)">
          {t("desktop.files.fetch")}
        </button>
      )}
      <IconBtn icon="lucide:download" title={t("desktop.files.saveTo")} onClick={onSave} />
    </div>
  );
}

export function FilesTray({ listId, files, items, fetchFiles, dragOut: startDrag, onSend, onClose }: TrayProps) {
  const { t } = useTranslation();
  const doc = useWindowDocument();
  const rootRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => topLevel(files), [files]);
  const auto = useMemo(() => autoFetch(files), [files]);
  const stateOf = (index: number): FileItem => items[index] ?? { status: "idle" };
  const run = (indices: number[], dest?: string) => void fetchFiles(indices, dest).catch(() => {});

  useEffect(() => {
    if (!auto) return;
    const idle = rows.filter((row) => stateOf(row.index).status === "idle").flatMap((row) => row.indices);
    if (idle.length) run(idle);
  }, [listId]);

  useEffect(() => {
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
  }, [doc, onClose]);

  const saveTo = async (indices: number[]) => {
    const dir = await pickLocalPath({ directory: true });
    if (dir) run(indices, dir);
  };
  const dragOut = (row: TrayItem) => {
    const state = stateOf(row.index);
    if (state.status === "ready") {
      if (state.paths?.length) void startDrag(row.index, state.paths);
    } else if (state.status !== "fetching") run(row.indices);
  };
  const bytes = totalBytes(rows);

  return (
    <div ref={rootRef} className="surface-float absolute left-0 top-full mt-1 z-50 flex flex-col w-[23rem]">
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <span className="text-xs font-bold uppercase tracking-widest text-(--t-text-dim)">{t("desktop.files.title")}</span>
        {rows.length > 0 && <span className="ml-auto text-xs text-(--t-text-dim)">{t("desktop.files.items", { count: rows.length })}</span>}
      </div>
      <div className="px-1 pb-1.5">
        {!auto && (
          <div className="mx-2 mt-1 mb-1.5 flex items-start gap-2 px-2.5 py-2 rounded-lg text-xs bg-[color-mix(in_srgb,var(--t-status-warning)_12%,transparent)] text-(--t-status-warning)">
            <Icon icon="lucide:hard-drive-download" width={14} className="shrink-0 mt-px" />
            <span>{bytes === null ? t("desktop.files.largeNoteUnsized") : t("desktop.files.largeNote", { size: formatSize(bytes) })}</span>
          </div>
        )}
        {rows.length === 0 && <p className="px-3 py-3 text-xs text-(--t-text-dim)">{t("desktop.files.empty")}</p>}
        <div className="flex flex-col">
          {rows.map((row) => (
            <FileRow key={row.index} item={row} state={stateOf(row.index)} onFetch={() => run(row.indices)} onSave={() => void saveTo(row.indices)} onDrag={() => dragOut(row)} />
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 px-3 py-2.5 border-t border-t-(--t-border)">
        {onSend && <ToolbarButton icon="lucide:upload" iconSize={16} label={t("desktop.files.sendFiles")} onClick={() => { onSend(); onClose(); }} className="ml-auto" />}
        <ToolbarButton icon="lucide:download" iconSize={16} label={t("desktop.files.saveAll")} className={onSend ? "" : "ml-auto"} disabled={rows.length === 0} onClick={() => void saveTo(rows.flatMap((row) => row.indices))} />
      </div>
    </div>
  );
}
