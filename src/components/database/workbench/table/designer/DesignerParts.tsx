// Row parts shared by the column, index and foreign key editors: the colored
// change marker and the drop / restore toggle.
import { useTranslation } from "react-i18next";
import { ToolButton } from "../../results/ToolButton";
import type { ItemStatus } from "./designChecks";

const STATUS_COLOR: Record<ItemStatus, string> = {
  new: "var(--t-status-connected)",
  modified: "var(--t-accent)",
  dropped: "var(--t-status-error)",
  unchanged: "transparent",
};

/** Row classes; dropped rows are struck through and dimmed. */
export function rowClass(dropped: boolean): string {
  return "rounded-md hover:bg-(--t-bg-card-hover)" + (dropped ? " opacity-50 line-through" : "");
}

export function StatusMark({ status }: { status: ItemStatus }) {
  const { t } = useTranslation();
  return (
    <span
      aria-hidden
      className="h-6 w-1 rounded-full"
      style={{ background: STATUS_COLOR[status] }}
      title={t("database.table.design.status." + status)}
    />
  );
}

export function DropToggle({ dropped, dropLabel, restoreLabel, onDrop, onRestore }: {
  dropped: boolean;
  dropLabel: string;
  restoreLabel: string;
  onDrop: () => void;
  onRestore: () => void;
}) {
  return dropped ? (
    <ToolButton icon="lucide:undo-2" label={restoreLabel} onClick={onRestore} />
  ) : (
    <ToolButton icon="lucide:trash-2" tone="danger" label={dropLabel} onClick={onDrop} />
  );
}
