// Query history side panel: searchable, click inserts into the editor,
// double-click (or Ctrl+Enter) runs the statement again.
import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { primaryModifier } from "@/utils/primaryModifier";
import { ToolButton } from "../results/ToolButton";
import { notify } from "../results/notify";
import { historyList, searchHistory, type HistoryEntry } from "./queryHistory";
import { SidePanelFrame } from "./SidePanelFrame";
import { sqlPreview } from "./queryTitle";

interface Props {
  /** Vault scope; null keeps history in memory only. */
  scope: string | null;
  onInsert: (sql: string) => void;
  onRun: (sql: string) => void;
  onClose: () => void;
}

function EntryMeta({ entry }: { entry: HistoryEntry }) {
  const { t } = useTranslation();
  return (
    <span className="flex items-center gap-2 text-[11px] text-(--t-text-dim) tabular-nums">
      <span>{new Date(entry.at).toLocaleString()}</span>
      {entry.database && <span className="truncate">{entry.database}</span>}
      <span>{t("database.results.grid.elapsed", { ms: entry.elapsedMs })}</span>
      {entry.error ? (
        <span className="text-(--t-status-error)">{t("database.query.history.failed")}</span>
      ) : entry.rows !== null ? (
        <span>{t("database.results.grid.rows", { count: entry.rows })}</span>
      ) : null}
    </span>
  );
}

export function HistoryPanel({ scope, onInsert, onRun, onClose }: Props) {
  const { t } = useTranslation();
  const history = historyList.useList(scope);
  const [search, setSearch] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const entries = searchHistory(history.items, search);

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, entry: HistoryEntry) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    e.stopPropagation();
    if (primaryModifier(e.nativeEvent)) onRun(entry.sql);
    else onInsert(entry.sql);
  }

  async function clear() {
    setConfirmClear(false);
    try {
      await historyList.update(scope, () => []);
    } catch (error) {
      notify(t("database.query.history.saveFailed", { error: String(error) }), "error");
    }
  }

  return (
    <SidePanelFrame
      title={t("database.query.history.title")}
      icon="lucide:history"
      search={search}
      onSearch={setSearch}
      searchLabel={t("database.query.history.search")}
      onClose={onClose}
      actions={
        <ToolButton
          icon="lucide:trash-2"
          label={t("database.query.history.clear")}
          disabled={!history.items.length}
          onClick={() => setConfirmClear(true)}
        />
      }
      toolbar={
        scope === null ? (
          <p className="flex items-center gap-1.5 text-[11px] text-(--t-text-dim)">
            <Icon icon="lucide:info" width={11} />
            {t("database.query.history.memoryOnly")}
          </p>
        ) : null
      }
    >
      {history.status === "error" && (
        <p role="alert" className="p-3 text-xs text-(--t-status-error)">
          {t("database.query.history.loadFailed", { error: history.error })}
        </p>
      )}
      {history.status === "loading" && <p className="p-3 text-xs text-(--t-text-dim)">{t("database.shared.loading")}</p>}
      {history.status === "ready" && !entries.length && (
        <p className="p-3 text-xs text-(--t-text-dim)">{t("database.query.history.empty")}</p>
      )}
      <ul aria-label={t("database.query.history.title")}>
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              title={entry.error ? entry.sql + "\n\n" + entry.error : entry.sql}
              onClick={() => onInsert(entry.sql)}
              onDoubleClick={() => onRun(entry.sql)}
              onKeyDown={(e) => onKeyDown(e, entry)}
              className="w-full flex flex-col gap-0.5 px-3 py-1.5 text-left border-b border-(--t-border) hover:bg-(--t-bg-card-hover) focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--t-accent)"
            >
              <code className="truncate text-xs font-mono text-(--t-text-primary)">{sqlPreview(entry.sql)}</code>
              <EntryMeta entry={entry} />
            </button>
          </li>
        ))}
      </ul>
      {confirmClear && (
        <ConfirmModal
          title={t("database.query.history.clearTitle")}
          message={t("database.query.history.clearMessage")}
          confirmLabel={t("database.query.history.clear")}
          onConfirm={() => void clear()}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </SidePanelFrame>
  );
}
