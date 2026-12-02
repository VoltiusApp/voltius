// Status bar of one session: environment, database/schema, transaction state
// with commit/rollback, auto-commit switch, the last activity, server version
// and the read-only marker.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { notifyError } from "@/utils/notifyError";
import { formatNumber, formatTime } from "@/utils/localeFormat";
import type { LastActivity, WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { environmentColor } from "../connections/openConnection";
import { ToolButton } from "./results/ToolButton";
import {
  beginTransaction,
  commitTransaction,
  rollbackTransaction,
  setAutoCommit,
} from "./sessionActions";
import { shortcutLabel } from "./shortcuts";

export function formatElapsed(ms: number): string {
  if (ms < 1000) return ms + " ms";
  return (ms / 1000).toFixed(ms < 10_000 ? 2 : 1) + " s";
}

const MINI = "h-5 min-w-5 rounded-sm text-[11px]";

function Segment({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span title={title} className="flex items-center gap-1 shrink-0 min-w-0 whitespace-nowrap">
      {children}
    </span>
  );
}

function TransactionStatus({ session }: { session: WorkbenchSession }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const tx = session.transaction;
  const auto = tx.mode === "auto";
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };
  const toggleAuto = () => {
    try {
      setAutoCommit(session, !auto);
    } catch (error) {
      notifyError(error);
    }
  };
  return (
    <span className="flex items-center gap-1 shrink-0">
      <button
        type="button"
        role="switch"
        aria-checked={auto}
        onClick={toggleAuto}
        title={t(auto ? "database.workbench.status.autoCommitOn" : "database.workbench.status.autoCommitOff")}
        className="flex items-center gap-1 h-5 px-1 rounded-sm hover:bg-(--t-bg-card-hover) hover:text-(--t-text-primary) focus-visible:outline-2 focus-visible:outline-(--t-accent)"
      >
        <Icon
          icon={auto ? "lucide:toggle-right" : "lucide:toggle-left"}
          width={15}
          className={auto ? "text-(--t-accent)" : "text-(--t-text-dim)"}
        />
        {t("database.workbench.status.autoCommit")}
      </button>
      {tx.open && (
        <>
          <span
            role="status"
            className="flex items-center gap-1 h-5 px-1.5 rounded-sm font-semibold text-(--t-status-warning) bg-[color-mix(in_srgb,var(--t-status-warning)_15%,transparent)]"
          >
            <Icon icon="lucide:git-commit-vertical" width={12} />
            {t("database.workbench.status.transactionOpen", { count: tx.statements })}
          </span>
          <ToolButton
            icon="lucide:check"
            label={t("database.shared.commit")}
            text={t("database.shared.commit")}
            disabled={busy}
            onClick={() => void run(() => commitTransaction(session))}
            className={MINI}
            iconSize={12}
          />
          <ToolButton
            icon="lucide:undo-2"
            label={t("database.shared.rollback")}
            text={t("database.shared.rollback")}
            tone="danger"
            disabled={busy}
            onClick={() => void run(() => rollbackTransaction(session))}
            className={MINI}
            iconSize={12}
          />
        </>
      )}
      {!tx.open && !auto && (
        <ToolButton
          icon="lucide:play"
          label={t("database.shared.begin")}
          text={t("database.workbench.status.begin")}
          disabled={busy}
          onClick={() => void run(() => beginTransaction(session))}
          className={MINI}
          iconSize={12}
        />
      )}
    </span>
  );
}

function Activity({ last }: { last?: LastActivity }) {
  const { t } = useTranslation();
  if (!last) return <span className="flex-1" />;
  const parts = [last.label];
  if (last.rows !== null)
    parts.push(t("database.workbench.status.rows", { count: last.rows, formatted: formatNumber(last.rows) }));
  parts.push(formatElapsed(last.elapsedMs));
  const text = last.error ? last.label + ": " + last.error : parts.join(" · ");
  return (
    <span
      title={text + "\n" + formatTime(last.at)}
      className={`flex items-center gap-1 flex-1 min-w-0 ${last.error ? "text-(--t-status-error)" : ""}`}
    >
      <Icon
        icon={last.error ? "lucide:circle-alert" : "lucide:circle-check"}
        width={12}
        className={`shrink-0 ${last.error ? "" : "text-(--t-status-connected)"}`}
      />
      <span className="truncate">{text}</span>
    </span>
  );
}

export function StatusBar({
  session,
  shortcutsOpen,
  onToggleShortcuts,
}: {
  session: WorkbenchSession;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
}) {
  const { t } = useTranslation();
  const color = environmentColor(session.environment, session.color);
  const schema = session.explorer.schema;
  return (
    <footer
      aria-label={t("database.workbench.status.label")}
      className="flex items-center gap-3 h-6 px-2 shrink-0 min-w-0 border-t border-(--t-border) bg-(--t-bg-status-bar) text-[11.5px] text-(--t-text-secondary)"
    >
      {session.environment && (
        <Segment>
          <span aria-hidden className="size-2 rounded-full" style={{ background: color }} />
          <span className="font-semibold uppercase tracking-wide" style={{ color }}>
            {t("database.shared.environments." + session.environment)}
          </span>
        </Segment>
      )}
      <Segment title={t("database.workbench.status.location")}>
        <Icon icon="lucide:database" width={12} className="text-(--t-text-dim)" />
        <span className="truncate">{session.database || session.name}</span>
        {schema && <span className="truncate text-(--t-text-dim)">/ {schema}</span>}
      </Segment>
      <TransactionStatus session={session} />
      <Activity last={session.last} />
      {session.serverVersion && (
        <span className="truncate max-w-[16rem] text-(--t-text-dim)" title={session.serverVersion}>
          {session.serverVersion}
        </span>
      )}
      {!session.writable && (
        <Segment title={t("database.shared.readOnlyBlocked")}>
          <Icon icon="lucide:lock" width={12} className="text-(--t-status-warning)" />
          {t("database.workbench.status.readOnly")}
        </Segment>
      )}
      <ToolButton
        icon="lucide:keyboard"
        label={t("database.workbench.shortcuts.title")}
        shortcut={shortcutLabel("shortcuts")}
        pressed={shortcutsOpen}
        onClick={onToggleShortcuts}
        data-shortcuts-toggle=""
        className={MINI}
        iconSize={13}
      />
    </footer>
  );
}
