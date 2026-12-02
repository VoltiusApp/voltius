// Toolbar of the query tab: run / script / cancel / explain, editing helpers,
// files and saved queries, row limit, transaction controls, side panels.
import { useTranslation } from "react-i18next";
import { Toggle } from "@/components/shared/Toggle";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { MenuButton } from "../results/MenuButton";
import { ToolButton, ToolbarDivider, type ToolButtonProps } from "../results/ToolButton";
import { shortcutLabel, type QueryAction } from "./queryShortcuts";

export const MAX_ROWS_OPTIONS = [500, 1000, 5000, 10000] as const;

export type ToolbarAction = QueryAction | "explainAnalyze" | "commit" | "rollback";
export type SidePanel = "history" | "saved" | null;

interface Props {
  session: WorkbenchSession;
  running: boolean;
  maxRows: number;
  onMaxRows: (rows: number) => void;
  continueOnError: boolean;
  onContinueOnError: (value: boolean) => void;
  panel: SidePanel;
  onAction: (action: ToolbarAction) => void;
  onAutoCommit: (auto: boolean) => void;
}

function TransactionControls({ session, running, onAction, onAutoCommit }: Pick<Props, "session" | "running" | "onAction" | "onAutoCommit">) {
  const { t } = useTranslation();
  const tx = session.transaction;
  return (
    <div className="flex items-center gap-1">
      <label className="flex items-center gap-1.5 px-1 text-xs text-(--t-text-secondary)" title={t("database.query.toolbar.autoCommitHint")}>
        <Toggle
          checked={tx.mode === "auto"}
          onChange={onAutoCommit}
          disabled={running || (tx.mode === "manual" && tx.open)}
          aria-label={t("database.query.toolbar.autoCommit")}
        />
        {t("database.query.toolbar.autoCommit")}
      </label>
      {tx.open && (
        <span className="flex items-center gap-0.5 pl-1 rounded-md bg-[color-mix(in_srgb,var(--t-status-warning)_12%,transparent)]">
          <span className="px-1 text-[11px] font-medium text-(--t-status-warning) tabular-nums">
            {t("database.query.toolbar.transactionOpen", { count: tx.statements })}
          </span>
          <ToolButton
            icon="lucide:undo-2"
            tone="warning"
            label={t("database.shared.rollback")}
            disabled={running}
            onClick={() => onAction("rollback")}
          />
          <ToolButton
            icon="lucide:check-check"
            tone="warning"
            text={t("database.shared.commit")}
            label={t("database.shared.commit")}
            disabled={running}
            onClick={() => onAction("commit")}
          />
        </span>
      )}
    </div>
  );
}

export function QueryToolbar(props: Props) {
  const { running, maxRows, onMaxRows, continueOnError, onContinueOnError, panel, onAction } = props;
  const { t } = useTranslation();
  const button = (action: QueryAction, icon: string, extra: Partial<ToolButtonProps> = {}) => (
    <ToolButton
      icon={icon}
      label={t("database.query.toolbar." + action)}
      shortcut={shortcutLabel(action)}
      onClick={() => onAction(action)}
      {...extra}
    />
  );
  const scriptItems: ContextMenuItem[] = [
    { label: t("database.query.toolbar.runScript"), icon: "lucide:list-video", shortcut: shortcutLabel("runScript"), onClick: () => onAction("runScript") },
    {
      label: t("database.query.toolbar.continueOnError"),
      icon: continueOnError ? "lucide:square-check" : "lucide:square",
      divider: true,
      onClick: () => onContinueOnError(!continueOnError),
    },
  ];
  const rowItems: ContextMenuItem[] = MAX_ROWS_OPTIONS.map((rows) => ({
    label: t("database.query.toolbar.rows", { count: rows, formatted: rows.toLocaleString() }),
    icon: rows === maxRows ? "lucide:check" : "lucide:dot",
    onClick: () => onMaxRows(rows),
  }));

  return (
    <div
      role="toolbar"
      aria-label={t("database.query.toolbar.label")}
      className="flex items-center gap-0.5 h-9 px-1.5 shrink-0 overflow-x-auto border-b border-(--t-border) bg-(--t-bg-toolbar)"
    >
      {button("run", "lucide:play", { tone: "accent", text: t("database.query.toolbar.runShort"), disabled: running, className: "pl-1.5" })}
      {button("runScript", "lucide:list-video", { disabled: running })}
      <MenuButton
        icon="lucide:settings-2"
        label={t("database.query.toolbar.scriptOptions")}
        items={scriptItems}
        disabled={running}
        pressed={continueOnError}
        iconSize={13}
      />
      {button("cancel", "lucide:square", { tone: "danger", disabled: !running })}
      <ToolbarDivider />
      {button("explain", "lucide:git-fork", { disabled: running })}
      <ToolButton
        icon="lucide:activity"
        label={t("database.query.toolbar.explainAnalyze")}
        disabled={running}
        onClick={() => onAction("explainAnalyze")}
      />
      <ToolbarDivider />
      {button("format", "lucide:wand-sparkles")}
      {button("comment", "lucide:message-square-code")}
      <ToolbarDivider />
      {button("open", "lucide:folder-open")}
      {button("save", "lucide:save")}
      {button("saveQuery", "lucide:bookmark-plus")}
      <span className="flex-1 min-w-2" />
      <MenuButton
        icon="lucide:rows-3"
        label={t("database.query.toolbar.maxRows")}
        text={maxRows.toLocaleString()}
        items={rowItems}
      />
      <ToolbarDivider />
      <TransactionControls {...props} />
      <ToolbarDivider />
      {button("history", "lucide:history", { pressed: panel === "history" })}
      {button("saved", "lucide:bookmark", { pressed: panel === "saved" })}
    </div>
  );
}
