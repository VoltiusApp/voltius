import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { AdaptiveDialog, DialogActions, DialogButton } from "@/components/shared/AdaptiveDialog";
import { useTransferQueueStore } from "@/stores/transferQueueStore";
import { useIsMobile } from "@/utils/platform";
import { type FileEntry, type ConflictResolution, formatSize } from "./SFTPTypes";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";

export function ConflictDialog({ conflict, conflictNumber, totalConflicts, onResolve }: {
  conflict: FileEntry;
  conflictNumber: number;
  totalConflicts: number;
  onResolve: (r: ConflictResolution) => void;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const hasMore = totalConflicts > 1;
  const title = t("fileTransfer.conflict.title");
  const progress = hasMore ? t("fileTransfer.conflict.conflictOf", { number: conflictNumber, total: totalConflicts }) : undefined;
  const section = mobile ? "" : "px-5 py-4";

  return (
    <AdaptiveDialog
      onClose={() => onResolve("cancel")}
      title={title}
      subtitle={progress}
      className="relative z-10 flex flex-col overflow-hidden w-[26.667rem] max-w-[90vw]"
      desktopHeader={
        <div className="flex items-center gap-3 px-5 py-4 border-b border-b-(--t-border)">
          <div
            className="flex items-center justify-center rounded-lg shrink-0 w-[2.133rem] h-[2.133rem]"
            style={{ background: "color-mix(in srgb, #f59e0b 18%, transparent)" }}
          >
            <Icon icon="lucide:triangle-alert" width={16} className="text-[#f59e0b]" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-(--t-text-primary)">{title}</p>
            {progress && <p className="text-xs text-(--t-text-dim)">{progress}</p>}
          </div>
        </div>
      }
      footer={
        <DialogActions className={mobile ? "" : `${section} items-center flex-wrap border-t border-t-(--t-border)`}>
          <DialogButton tone="ghost" compact className="mr-auto" onClick={() => onResolve("cancel")}>
            {t("common.action.cancel")}
          </DialogButton>
          <DialogButton tone="secondary" compact onClick={() => onResolve("skip")}>
            {t("fileTransfer.conflict.skip")}
          </DialogButton>
          {hasMore && (
            <DialogButton tone="secondary" compact onClick={() => onResolve("skip-all")}>
              {t("fileTransfer.conflict.skipAll")}
            </DialogButton>
          )}
          <DialogButton tone="primary" compact onClick={() => onResolve("overwrite")}>
            {t("fileTransfer.conflict.overwrite")}
          </DialogButton>
          {hasMore && (
            <DialogButton tone="primary" compact onClick={() => onResolve("overwrite-all")}>
              {t("fileTransfer.conflict.overwriteAll")}
            </DialogButton>
          )}
        </DialogActions>
      }
    >
      <div className={section}>
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-(--t-bg-elevated) border border-(--t-border)">
          <Icon icon={conflict.isDir ? "lucide:folder" : "lucide:file"} width={18} className="shrink-0" style={{ color: conflict.isDir ? FOLDER_ICON_COLOR : "var(--t-text-dim)" }} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate text-(--t-text-primary)">{conflict.name}</p>
            {!conflict.isDir && <p className="text-xs text-(--t-text-dim)">{formatSize(conflict.size)}</p>}
          </div>
        </div>
        <p className="text-xs mt-2 text-(--t-text-dim)">
          {t("fileTransfer.conflict.description")}
        </p>
      </div>
    </AdaptiveDialog>
  );
}

export function PendingConflictDialog() {
  const pending = useTransferQueueStore((s) => s.pending);
  const resolvePending = useTransferQueueStore((s) => s.resolvePending);
  if (!pending) return null;
  return (
    <ConflictDialog
      conflict={pending.conflicts[0]}
      conflictNumber={pending.totalConflicts - pending.conflicts.length + 1}
      totalConflicts={pending.totalConflicts}
      onResolve={resolvePending}
    />
  );
}
