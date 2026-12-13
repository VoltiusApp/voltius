import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { Connection, Snippet } from "@/types";
import { activeDatabase, activeTab, closeGuard, useDatabaseStore, type CloseGuard, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { hostObjects, useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { useDatabaseDesignStore } from "@/stores/databaseDesignStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import { useAllSnippets } from "@/hooks/useAllSnippets";
import { searchHistory, type DbHistoryEntry } from "@/lib/database/history";
import {
  editedDetails, hostScope, isGlobalQuery, saveBlock, savedQueriesFor, savedQueryFields, savedQueryForm, savedQueryIcon, savedQuerySummary, scopeOnDatabase, sqlSteps,
  type SavedQueryDetails,
} from "@/lib/database/savedQueries";
import { snippetToForm } from "@/utils/snippetForm";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatNumber, formatRelative } from "@/utils/localeFormat";
import { useSearchMatcher } from "@/utils/search";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import MobileFilterBar from "@/components/mobile/MobileFilterBar";
import { ActionSheet } from "../mobile/ActionSheet";
import { menuItems, type ActionChoice } from "./ExportControls";
import { IconOnlyButton } from "./IconOnlyButton";
import { reasonTitle } from "@/components/shared/greyed";

function closeCopy(tab: DbQueryTab, guard: CloseGuard): { key: string; fallback?: string } {
  if (guard !== "running") return { key: guard };
  if (useDatabaseDesignStore.getState().designs[tab.id]?.applying) return { key: "designRunning" };
  return tab.tool ? { key: `${tab.tool.kind}Running`, fallback: "toolRunning" } : { key: "running" };
}

/** Closing a tab that runs a query or holds staged edits asks first. */
export function useTabClose(sessionId: string) {
  const { t } = useTranslation();
  const closeTab = useDatabaseStore((s) => s.closeTab);
  const [pending, setPending] = useState<{ tab: DbQueryTab; guard: CloseGuard } | null>(null);
  const request = (tab: DbQueryTab) => {
    const guard = closeGuard(tab);
    if (guard) setPending({ tab, guard });
    else void closeTab(sessionId, tab.id);
  };
  const text = ({ tab, guard }: { tab: DbQueryTab; guard: CloseGuard }, part: "Title" | "Message") => {
    const { key, fallback } = closeCopy(tab, guard);
    const values = { name: tab.name };
    const defaultValue = fallback && t(`database.tabs.close.${fallback}${part}`, values);
    return t(`database.tabs.close.${key}${part}`, defaultValue ? { ...values, defaultValue } : values);
  };
  const confirm = pending && (
    <ConfirmModal
      tone="warning"
      icon={pending.guard === "running" ? "lucide:square" : "lucide:undo-2"}
      title={text(pending, "Title")}
      message={text(pending, "Message")}
      confirmLabel={t("database.tabs.close.confirm")}
      onConfirm={() => { void closeTab(sessionId, pending.tab.id); setPending(null); }}
      onCancel={() => setPending(null)}
    />
  );
  return { request, confirm };
}

/** Opens SQL in a new tab, or the tab already holding a saved query; `onOpened` follows either. */
function useQueryOpeners(sessionId: string, session: DbSessionState, onOpened?: () => void) {
  const addTab = useDatabaseStore((s) => s.addTab);
  const openSavedQuery = useDatabaseStore((s) => s.openSavedQuery);
  const draft = useDatabaseStore((s) => s.draft);
  const opened = (opening: () => unknown) => {
    opening();
    onOpened?.();
  };
  return {
    open: (text: string) => opened(() => addTab(sessionId, { text })),
    openSaved: (s: Snippet) => opened(() => openSavedQuery(sessionId, s)),
    insert: (sql: string) => opened(() => draft(sessionId, session.engine, sql, "insert")),
  };
}

export type QueryFormTarget = { snippet?: Snippet };

export function useSavedQueryWrites(sessionId: string, session: DbSessionState, connection: Connection) {
  const all = useAllSnippets();
  const createSnippet = useSnippetStore((s) => s.createSnippet);
  const updateSnippet = useSnippetStore((s) => s.updateSnippet);
  const updateTab = useDatabaseStore((s) => s.updateTab);
  const tab = activeTab(session);
  const database = activeDatabase(session);
  const linked = tab.savedQueryId ? all.find((s) => s.id === tab.savedQueryId && !s.deleted_at) : undefined;
  return {
    tab,
    database,
    linked,
    saveChanges: () => linked && updateSnippet(linked.id, {
      ...snippetToForm(linked), steps: sqlSteps(tab.text), database: scopeOnDatabase(linked, database),
    }),
    create: async (details: SavedQueryDetails) => {
      const form = savedQueryForm({ details, sql: tab.text, hostId: connection.id, database, vaultId: connection.vault_id });
      // A team host whose vault this member can't write to keeps the query in their own vault.
      const created = await createSnippet(form).catch(() => createSnippet({ ...form, vault_id: "personal" }));
      updateTab(sessionId, tab.id, { savedQueryId: created.id, name: form.name });
    },
    edit: (s: Snippet, details: SavedQueryDetails) => updateSnippet(s.id, { ...snippetToForm(s), ...editedDetails(s, details, connection.id, database) }),
  };
}

export function useSaveAction(sessionId: string, session: DbSessionState, connection: Connection, onNew: () => void) {
  const { t } = useTranslation();
  const { tab, database, linked, saveChanges } = useSavedQueryWrites(sessionId, session, connection);
  const block = saveBlock(tab.text, database, linked);
  return {
    label: t(linked ? "database.saved.update" : "database.saved.save"),
    title: block ? t(block === "empty" ? "database.saved.nothingToSave" : "database.saved.noChanges") : undefined,
    disabled: !!block,
    run: () => (linked ? void saveChanges() : onNew()),
  };
}

function ListEmpty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-8 text-sm text-center text-(--t-text-dim)">{children}</p>;
}

function RowIconButton({ icon, label, mobile, onClick }: { icon: string; label: string; mobile: boolean; onClick: (anchor: DOMRect) => void }) {
  return (
    <IconOnlyButton
      icon={icon}
      label={label}
      size={mobile ? 20 : 14}
      className={`rounded-md text-(--t-text-dim) hover:text-(--t-text-primary) hover:bg-(--t-bg-input) ${mobile ? "w-11 h-11" : "w-7 h-7"}`}
      onClick={(e) => { e.stopPropagation(); onClick(e.currentTarget.getBoundingClientRect()); }}
    />
  );
}

function LibraryRow({ attr, mobile, align = "items-center", title, onOpen, onContextMenu, children }: {
  attr: Record<string, string>;
  mobile: boolean;
  align?: string;
  title?: string;
  onOpen: () => void;
  onContextMenu?: (e: MouseEvent) => void;
  children: ReactNode;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      {...attr}
      title={title}
      className={`group flex ${align} gap-2 px-3 cursor-pointer hover:bg-(--t-bg-card-hover) ${mobile ? "py-3" : "py-2"}`}
      onClick={onOpen}
      onKeyDown={(k) => { if (k.key === "Enter" && k.target === k.currentTarget) onOpen(); }}
      onContextMenu={onContextMenu}
    >
      {children}
    </div>
  );
}

function SearchField({ mobile, value, onChange, placeholder }: { mobile: boolean; value: string; onChange: (v: string) => void; placeholder: string }) {
  if (mobile) return <MobileFilterBar attr="mobile-db-library-search" value={value} onChange={onChange} placeholder={placeholder} inset="px-2 pb-2" />;
  return (
    <div className="flex px-2 py-2 shrink-0 border-b border-b-(--t-border)">
      <FilterInput full value={value} onChange={onChange} placeholder={placeholder} />
    </div>
  );
}

function historyMeta(t: ReturnType<typeof useTranslation>["t"], e: DbHistoryEntry): string {
  return [
    formatRelative(e.at),
    e.durationMs !== null && t("database.history.duration", { n: formatNumber(e.durationMs) }),
    !e.error && e.rows !== null && t("database.history.rows", { count: e.rows, n: formatNumber(e.rows) }),
  ].filter(Boolean).join(" · ");
}

export function QueryHistoryList({ sessionId, session, connection, mobile = false, onOpened }: {
  sessionId: string; session: DbSessionState; connection: Connection; mobile?: boolean; onOpened?: () => void;
}) {
  const { t } = useTranslation();
  const history = useDatabaseWorkbenchStore((s) => s.history);
  const clearHistory = useDatabaseWorkbenchStore((s) => s.clearHistory);
  const [recording] = useToggle("command-history");
  const [query, setQuery] = useState("");
  const [clearing, setClearing] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const entries = useMemo(() => searchHistory(history, connection.id, query), [history, connection.id, query]);
  const hasAny = history.some((e) => e.hostId === connection.id);
  const hasDrafts = useDatabaseWorkbenchStore((s) => !!s.drafts[connection.id]);
  const hasRecent = useDatabaseWorkbenchStore((s) => hostObjects(s.objects, connection.id).recent.length > 0);
  const { open, insert } = useQueryOpeners(sessionId, session, onOpened);

  return (
    <div data-db-history className="flex flex-col flex-1 min-h-0">
      <SearchField mobile={mobile} value={query} onChange={setQuery} placeholder={t("database.history.search")} />
      {!recording && <p className="px-3 py-2 text-xs text-(--t-text-dim)">{t("database.history.off")}</p>}
      <ul className="flex-1 min-h-0 overflow-y-auto py-1">
        {entries.map((e) => (
          <li key={e.id}>
            <LibraryRow
              attr={{ "data-db-history-entry": e.id }}
              mobile={mobile}
              align="items-start"
              title={t("database.history.openInTab")}
              onOpen={() => open(e.sql)}
            >
              <div className="flex-1 min-w-0">
                <p className={`font-mono wrap-break-word text-(--t-text-primary) ${expanded === e.id ? "" : "line-clamp-3"} ${mobile ? "text-sm" : "text-xs"}`}>{e.sql}</p>
                {e.error && (
                  <button
                    type="button"
                    data-db-history-error
                    aria-expanded={expanded === e.id}
                    title={e.error}
                    className={`block w-full mt-1 text-left font-mono text-[11px] text-(--t-status-error) ${expanded === e.id ? "whitespace-pre-wrap wrap-break-word" : "truncate"}`}
                    onClick={(c) => { c.stopPropagation(); setExpanded(expanded === e.id ? null : e.id); }}
                  >
                    {e.error}
                  </button>
                )}
                <p className="mt-1 flex items-center gap-1.5 text-[11px] text-(--t-text-dim) tabular-nums">
                  {e.agent && (
                    <span className="px-1 rounded-sm font-semibold text-(--t-accent) bg-[color-mix(in_srgb,var(--t-accent)_12%,transparent)]">{t("database.history.agent")}</span>
                  )}
                  {e.error && <span className="font-semibold text-(--t-status-error)">{t("database.history.failed")}</span>}
                  <span className="truncate">{historyMeta(t, e)}</span>
                </p>
              </div>
              <RowIconButton icon="lucide:text-cursor-input" label={t("database.history.insert")} mobile={mobile} onClick={() => insert(e.sql)} />
            </LibraryRow>
          </li>
        ))}
      </ul>
      {entries.length === 0 && <ListEmpty>{t(hasAny ? "database.history.noMatch" : "database.history.empty")}</ListEmpty>}
      <div className="flex justify-end px-3 py-2 shrink-0 border-t border-t-(--t-border)">
        <button
          type="button"
          disabled={!hasAny && !hasDrafts && !hasRecent}
          className={`flex items-center gap-1.5 font-medium text-(--t-status-error) disabled:opacity-40 hover:underline ${mobile ? "h-11 text-sm" : "text-xs"}`}
          onClick={() => setClearing(true)}
        >
          <Icon icon="lucide:trash-2" width={mobile ? 16 : 12} />
          {t("database.history.clear")}
        </button>
      </div>
      {clearing && (
        <ConfirmModal
          title={t("database.history.clearTitle")}
          message={t("database.history.clearMessage", { name: connectionDisplayName(connection) })}
          confirmLabel={t("database.history.clear")}
          onConfirm={() => { clearHistory(connection.id); setClearing(false); }}
          onCancel={() => setClearing(false)}
        />
      )}
    </div>
  );
}

export function SavedQueryList({ sessionId, session, connection, mobile = false, onOpened, onForm }: {
  sessionId: string; session: DbSessionState; connection: Connection; mobile?: boolean; onOpened?: () => void; onForm: (target: QueryFormTarget) => void;
}) {
  const { t } = useTranslation();
  const all = useAllSnippets();
  const updateSnippet = useSnippetStore((s) => s.updateSnippet);
  const deleteSnippet = useSnippetStore((s) => s.deleteSnippet);
  const save = useSaveAction(sessionId, session, connection, () => onForm({}));
  const { openSaved } = useQueryOpeners(sessionId, session, onOpened);
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState<Snippet | null>(null);
  const [actionsFor, setActionsFor] = useState<Snippet | null>(null);
  const menu = useContextMenu();
  const saved = useMemo(() => savedQueriesFor(all, connection.id), [all, connection.id]);
  const match = useSearchMatcher(query);
  const shown = saved.filter((s) => match(...savedQueryFields(s)));

  const update = (s: Snippet, change: Partial<Snippet>) => void updateSnippet(s.id, { ...snippetToForm(s), ...change });
  const choices = (s: Snippet): ActionChoice[] => [
    { key: "open", label: t("database.saved.open"), icon: "lucide:file-plus", run: () => openSaved(s) },
    { key: "edit", label: t("database.saved.edit"), icon: "lucide:pencil", run: () => onForm({ snippet: s }) },
    isGlobalQuery(s)
      ? { key: "scope", label: t("database.saved.makeLocal"), icon: "lucide:database", run: () => update(s, { database: hostScope(connection.id, activeDatabase(session)) }) }
      : { key: "scope", label: t("database.saved.makeGlobal"), icon: "lucide:globe", run: () => update(s, { database: {} }) },
    { key: "delete", label: t("common.action.delete"), icon: "lucide:trash-2", danger: true, run: () => setDeleting(s) },
  ];

  return (
    <div data-db-saved className="flex flex-col flex-1 min-h-0">
      <div className={`flex items-center gap-2 shrink-0 ${mobile ? "px-2 pb-2" : "px-2 pt-2"}`}>
        <button
          type="button"
          data-db-save-query
          disabled={save.disabled}
          {...reasonTitle(save.title)}
          className={`btn btn-primary flex-1 flex items-center justify-center gap-2 font-medium ${mobile ? "h-12 rounded-full text-sm" : "h-8 rounded-lg text-xs"}`}
          onClick={save.run}
        >
          <Icon icon="lucide:bookmark-plus" width={mobile ? 18 : 14} />
          {save.label}
        </button>
      </div>
      <SearchField mobile={mobile} value={query} onChange={setQuery} placeholder={t("database.saved.search")} />
      <ul className="flex-1 min-h-0 overflow-y-auto py-1">
        {shown.map((s) => (
          <li key={s.id}>
            <LibraryRow
              attr={{ "data-db-saved-query": s.id }}
              mobile={mobile}
              onOpen={() => openSaved(s)}
              onContextMenu={(e) => { setActionsFor(s); menu.open(e); }}
            >
              <Icon icon={savedQueryIcon(s)} width={mobile ? 18 : 14} className="shrink-0 text-(--t-text-dim)" />
              <div className="flex-1 min-w-0">
                <p className={`truncate font-medium text-(--t-text-primary) ${mobile ? "text-base" : "text-sm"}`}>{s.name}</p>
                <p className={`truncate text-(--t-text-dim) ${s.description ? "text-xs" : "font-mono text-[11px]"}`}>{savedQuerySummary(s)}</p>
              </div>
              <RowIconButton
                icon="lucide:ellipsis"
                label={t("database.saved.actions")}
                mobile={mobile}
                onClick={(anchor) => { setActionsFor(s); if (!mobile) menu.openAt(anchor); }}
              />
            </LibraryRow>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <ListEmpty>{t(saved.length ? "database.saved.noMatch" : "database.saved.empty")}</ListEmpty>}
      {actionsFor && !mobile && menu.pos && (
        <ContextMenu pos={menu.pos} onClose={() => { menu.close(); setActionsFor(null); }} header={{ title: actionsFor.name }} items={menuItems(choices(actionsFor))} />
      )}
      {actionsFor && mobile && (
        <ActionSheet title={actionsFor.name} attr="mobile-db-saved-action" choices={choices(actionsFor)} onClose={() => setActionsFor(null)} />
      )}
      {deleting && (
        <ConfirmModal
          title={t("database.saved.deleteTitle")}
          message={t("database.saved.deleteMessage", { name: deleting.name })}
          confirmLabel={t("common.action.delete")}
          onConfirm={() => { void deleteSnippet(deleting.id); setDeleting(null); }}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
