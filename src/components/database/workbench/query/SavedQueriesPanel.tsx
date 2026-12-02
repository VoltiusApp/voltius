// Saved queries side panel: filter by this connection or all, open, rename
// inline, delete with confirmation.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";
import { ToolButton } from "../results/ToolButton";
import { notify } from "../results/notify";
import {
  queriesFor,
  removeSavedQuery,
  renameSavedQuery,
  savedQueryList,
  type SavedQuery,
} from "./savedQueries";
import { SidePanelFrame } from "./SidePanelFrame";
import { sqlPreview } from "./queryTitle";

interface Props {
  scope: string | null;
  profileId?: string;
  activeId?: string;
  onOpen: (query: SavedQuery) => void;
  onClose: () => void;
}

function matches(query: SavedQuery, term: string): boolean {
  const needle = term.trim().toLowerCase();
  return !needle || [query.name, query.folder ?? "", query.sql].some((s) => s.toLowerCase().includes(needle));
}

function sorted(list: SavedQuery[]): SavedQuery[] {
  return [...list].sort(
    (a, b) => (a.folder ?? "").localeCompare(b.folder ?? "") || a.name.localeCompare(b.name),
  );
}

export function SavedQueriesPanel({ scope, profileId, activeId, onOpen, onClose }: Props) {
  const { t } = useTranslation();
  const saved = savedQueryList.useList(scope);
  const [search, setSearch] = useState("");
  const [onlyThis, setOnlyThis] = useState(!!profileId);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SavedQuery | null>(null);
  const list = sorted(queriesFor(saved.items, profileId, onlyThis).filter((q) => matches(q, search)));

  async function change(update: (items: SavedQuery[]) => SavedQuery[]) {
    try {
      await savedQueryList.update(scope, update);
    } catch (error) {
      notify(t("database.query.saved.saveFailed", { error: String(error) }), "error");
    }
  }

  const filterButton = (value: boolean, label: string) => (
    <button
      type="button"
      aria-pressed={onlyThis === value}
      onClick={() => setOnlyThis(value)}
      className={`flex-1 h-6 rounded text-[11px] transition-colors ${
        onlyThis === value ? "bg-(--t-bg-card) text-(--t-text-primary) shadow-(--t-ring)" : "text-(--t-text-dim) hover:text-(--t-text-primary)"
      }`}
    >
      {label}
    </button>
  );

  return (
    <SidePanelFrame
      title={t("database.query.saved.title")}
      icon="lucide:bookmark"
      search={search}
      onSearch={setSearch}
      searchLabel={t("database.query.saved.search")}
      onClose={onClose}
      toolbar={
        profileId ? (
          <div role="group" className="flex gap-0.5 p-0.5 rounded-md bg-(--t-bg-input)">
            {filterButton(true, t("database.query.saved.thisConnection"))}
            {filterButton(false, t("database.query.saved.all"))}
          </div>
        ) : null
      }
    >
      {saved.status === "error" && (
        <p role="alert" className="p-3 text-xs text-(--t-status-error)">
          {t("database.query.saved.loadFailed", { error: saved.error })}
        </p>
      )}
      {saved.status === "ready" && !list.length && (
        <p className="p-3 text-xs text-(--t-text-dim)">{t("database.query.saved.empty")}</p>
      )}
      <ul aria-label={t("database.query.saved.title")}>
        {list.map((query) => (
          <li
            key={query.id}
            className={`group flex items-center gap-1 pr-1 border-b border-(--t-border) hover:bg-(--t-bg-card-hover) ${
              query.id === activeId ? "bg-[color-mix(in_srgb,var(--t-accent)_8%,transparent)]" : ""
            }`}
          >
            {renaming === query.id ? (
              <div className="flex-1 px-3 py-1.5">
                <InlineNameEditor
                  value={query.name}
                  ariaLabel={t("database.query.saved.rename")}
                  className="w-full text-xs"
                  maxLength={200}
                  onCommit={(name) => {
                    setRenaming(null);
                    void change((items) => renameSavedQuery(items, query.id, name));
                  }}
                  onCancel={() => setRenaming(null)}
                />
              </div>
            ) : (
              <button
                type="button"
                title={query.sql}
                onClick={() => onOpen(query)}
                className="flex-1 min-w-0 flex flex-col gap-0.5 px-3 py-1.5 text-left focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--t-accent)"
              >
                <span className="flex items-center gap-1.5 min-w-0 text-xs text-(--t-text-primary)">
                  <Icon icon="lucide:file-code-2" width={12} className="shrink-0 text-(--t-accent)" />
                  <span className="truncate font-medium">{query.name}</span>
                  {query.folder && <span className="truncate text-[11px] text-(--t-text-dim)">{query.folder}</span>}
                </span>
                <code className="truncate text-[11px] font-mono text-(--t-text-dim)">{sqlPreview(query.sql)}</code>
              </button>
            )}
            <span className="flex opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
              <ToolButton icon="lucide:pencil" label={t("database.query.saved.rename")} onClick={() => setRenaming(query.id)} />
              <ToolButton icon="lucide:trash-2" tone="danger" label={t("database.shared.delete")} onClick={() => setDeleting(query)} />
            </span>
          </li>
        ))}
      </ul>
      {deleting && (
        <ConfirmModal
          title={t("database.query.saved.deleteTitle")}
          message={t("database.query.saved.deleteMessage", { name: deleting.name })}
          confirmLabel={t("database.shared.delete")}
          onConfirm={() => {
            const id = deleting.id;
            setDeleting(null);
            void change((items) => removeSavedQuery(items, id));
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
    </SidePanelFrame>
  );
}
