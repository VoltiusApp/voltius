import { ConfirmModal } from "@voltius/ui";
import type { PluginAPI } from "@/plugins/api";

export interface SnapshotAction {
  mode: "rollback" | "delete";
  snap: string;
}

/** Asks before a rollback or delete, on desktop and phones alike. */
export function SnapshotConfirm({ t, vmName, action, onConfirm, onCancel }: {
  t: PluginAPI["i18n"]["t"];
  vmName: string;
  action: SnapshotAction;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { mode, snap } = action;
  const rollback = mode === "rollback";
  return (
    <ConfirmModal
      title={t(rollback ? "rollbackConfirmTitle" : "deleteSnapshotConfirmTitle")}
      message={rollback ? t("rollbackConfirmBody", { name: vmName, snap }) : t("deleteSnapshotConfirmBody", { snap })}
      confirmLabel={t(rollback ? "rollbackButton" : "delete")}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
