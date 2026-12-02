import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { SidePanelLayout } from "@/components/shared/SidePanelLayout";
import type { LayoutMode, SortMode } from "@/components/shared/ToolbarViewControls";
import type { DatabaseSession } from "@/lib/database/client";
import { removeConnection, type SavedConnection } from "@/lib/database/profiles";
import type { Environment } from "@/lib/database/types";
import { useVaultStore } from "@/stores/vaultStore";
import type { CardActions } from "./ConnectionCard";
import { ConnectionForm } from "./ConnectionForm";
import { DiscoverDialog } from "./discover/DiscoverDialog";
import { draftFromRow, duplicateDraft, emptyDraft, type FormDraft, type NewConnectionStart } from "./form/draft";
import { Notice } from "./form/fields";
import { copyConnectionUrl, notify } from "./libraryActions";
import { LibraryList } from "./LibraryList";
import { LibraryToolbar } from "./LibraryToolbar";
import { buildEntries, filterEntries, folderNames, sortEntries, tagNames, tagSummary } from "./libraryModel";
import { databaseKey, metaOf } from "./meta";
import { openSavedConnection, PasswordRequiredError, type OpenStep } from "./openConnection";
import { PasswordPrompt } from "./PasswordPrompt";
import { isOneOf, usePref } from "./prefs";
import { forgetRecent, useRecent } from "./recent";
import { useLibraryData } from "./useLibraryData";

export interface ConnectionLibraryProps {
  /** JSON array of selected vault ids. */
  vault: string;
  /** Called after a session opened successfully. */
  onOpened: (session: DatabaseSession, meta: { environment: Environment; color?: string }) => void;
  /** Ids of saved profiles that currently have an open session (status dot). */
  openProfileIds: string[];
}

type PanelState =
  | { kind: "edit"; row: SavedConnection; id: number }
  | { kind: "new"; draft: FormDraft; start?: NewConnectionStart; id: number };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Typing targets keep their keys; library shortcuts only fire elsewhere. */
function isEditable(target: EventTarget) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

function useScopeName() {
  const vaults = useVaultStore((s) => s.vaults);
  return useCallback(
    (scope: string) =>
      (JSON.parse(scope) as string[]).map((id) => vaults.find((v) => v.id === id)?.name ?? id).join(", "),
    [vaults],
  );
}

export function ConnectionLibrary({ vault, onOpened, openProfileIds }: ConnectionLibraryProps) {
  const { t } = useTranslation();
  const data = useLibraryData(vault);
  const recent = useRecent();
  const scopeName = useScopeName();
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [layout, setLayout] = usePref<LayoutMode>("layout", "list", isOneOf("list", "grid"));
  const [sort, setSort] = usePref<SortMode>("sort", "name-asc", isOneOf("name-asc", "name-desc", "newest", "oldest"));
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [opening, setOpening] = useState<{ key: string; name: string; step: OpenStep } | null>(null);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState<{ row: SavedConnection; readOnly: boolean } | null>(null);
  const [deleting, setDeleting] = useState<SavedConnection | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const alive = useRef(true);
  const openingRef = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const defaultScope = JSON.stringify([(JSON.parse(vault) as string[])[0]]);
  const rows = useMemo(() => data.rows ?? [], [data.rows]);
  const entries = useMemo(
    () =>
      buildEntries(
        rows,
        {
          engine: (row) => t("database.shared.engines." + row.profile.engine),
          environment: (meta) => (meta.environment ? t("database.shared.environments." + meta.environment) : ""),
          scope: scopeName,
        },
        recent,
      ),
    [rows, recent, scopeName, t],
  );
  const visible = sortEntries(filterEntries(entries, search, tagFilter), sort);
  const tags = tagSummary(entries);

  async function openRow(row: SavedConnection, readOnly = false, password?: string) {
    if (openingRef.current) return;
    openingRef.current = true;
    const key = databaseKey(row);
    setError("");
    setOpening({ key, name: row.name, step: { kind: "database" } });
    try {
      const session = await openSavedConnection(row, {
        password,
        writable: readOnly ? false : undefined,
        onProgress: (step) => alive.current && setOpening({ key, name: row.name, step }),
      });
      const meta = metaOf(row);
      onOpened(session, { environment: meta.environment, color: meta.color || undefined });
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof PasswordRequiredError) setPrompt({ row, readOnly });
      else setError(t("database.connections.errors.openFailed", { name: row.name, detail: message(e) }));
    } finally {
      openingRef.current = false;
      if (alive.current) setOpening(null);
    }
  }

  const startNew = (start?: NewConnectionStart) => setPanel({ kind: "new", draft: emptyDraft(defaultScope), start, id: Date.now() });
  const edit = (row: SavedConnection) => setPanel({ kind: "edit", row, id: Date.now() });

  const actions: CardActions = {
    connect: (entry, readOnly) => void openRow(entry.row, readOnly),
    edit: (entry) => edit(entry.row),
    duplicate: (entry) =>
      setPanel({
        kind: "new",
        draft: duplicateDraft(entry.row, t("database.connections.copyName", { name: entry.row.name })),
        id: Date.now(),
      }),
    copyUrl: (entry) => void copyConnectionUrl(entry.row),
    remove: (entry) => setDeleting(entry.row),
  };

  async function confirmDelete(row: SavedConnection) {
    if (deleteBusy) return;
    setDeleteBusy(true);
    try {
      await removeConnection(row);
      data.remove(row);
      forgetRecent(databaseKey(row));
      setPanel((p) => (p?.kind === "edit" && databaseKey(p.row) === databaseKey(row) ? null : p));
      notify(t("database.connections.toast.deleted", { name: row.name }), "success");
    } catch (e) {
      setError(t("database.connections.errors.deleteFailed", { name: row.name, detail: message(e) }));
    } finally {
      setDeleteBusy(false);
      setDeleting(null);
    }
  }

  const form = panel && (
    <ConnectionForm
      key={panel.id}
      vault={vault}
      editing={panel.kind === "edit" ? panel.row : null}
      initial={panel.kind === "edit" ? draftFromRow(panel.row) : panel.draft}
      start={panel.kind === "new" ? panel.start : undefined}
      folders={folderNames(rows)}
      tags={tagNames(rows)}
      onClose={() => setPanel(null)}
      onDelete={(row) => setDeleting(row)}
      onSaved={(row, closed) => {
        data.upsert(row);
        if (!closed) return;
        setPanel(null);
        notify(t("database.connections.toast.saved", { name: row.name }), "success");
      }}
      onOpened={(session, meta) => {
        setPanel(null);
        onOpened(session, meta);
      }}
    />
  );

  function onLibraryKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target) || data.rows === null) return;
    if (e.key === "n" || e.key === "N") startNew();
    else if (e.key === "D" && e.shiftKey) setDiscovering(true);
    else return;
    e.preventDefault();
  }

  return (
    <SidePanelLayout panelOpen={!!panel} panelWidth={400} panel={form}>
      <div className="flex flex-col flex-1 min-h-0" onKeyDown={onLibraryKey}>
        <LibraryToolbar
          search={search}
          onSearch={setSearch}
          layout={layout}
          onLayout={setLayout}
          sort={sort}
          onSort={setSort}
          tags={tags.tags}
          tagCounts={tags.counts}
          tagFilter={tagFilter}
          onTagFilter={setTagFilter}
          disabled={data.rows === null}
          onNew={startNew}
          onDiscover={() => setDiscovering(true)}
        />
        {error && <ErrorBanner error={error} onDismiss={() => setError("")} />}
        {opening && (
          <div className="mx-5 mt-3">
            <Notice tone="connecting" role="status">
              {opening.step.kind === "ssh"
                ? t("database.connections.progress.ssh", { host: opening.step.host })
                : t("database.connections.progress.opening", { name: opening.name })}
            </Notice>
          </div>
        )}
        <section
          aria-label={t("database.connections.library.label")}
          aria-busy={data.rows === null && !data.error}
          className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-8"
        >
          {data.error ? (
            <EmptyState
              icon="lucide:database"
              title={t("database.connections.library.loadFailed")}
              body={data.error}
              action={{ label: t("database.shared.retry"), icon: "lucide:refresh-cw", onClick: data.reload }}
            />
          ) : data.rows === null ? (
            <p role="status" className="text-sm text-(--t-text-dim)">
              {t("database.connections.library.loading")}
            </p>
          ) : (
            <LibraryList
              entries={visible}
              total={entries.length}
              filtered={!!search.trim() || tagFilter.length > 0}
              layout={layout}
              openProfileIds={openProfileIds}
              openingKey={opening?.key ?? null}
              editingKey={panel?.kind === "edit" ? databaseKey(panel.row) : null}
              disabled={!!opening}
              actions={actions}
              onNew={() => startNew()}
              onDiscover={() => setDiscovering(true)}
            />
          )}
        </section>
      </div>
      {prompt && (
        <PasswordPrompt
          row={prompt.row}
          readOnly={prompt.readOnly}
          onCancel={() => setPrompt(null)}
          onEdit={() => {
            setPrompt(null);
            edit(prompt.row);
          }}
          onSubmit={(password) => {
            setPrompt(null);
            void openRow(prompt.row, prompt.readOnly, password);
          }}
        />
      )}
      {deleting && (
        <ConfirmModal
          title={t("database.connections.delete.title")}
          message={t("database.connections.delete.message", { name: deleting.name })}
          confirmLabel={t("database.connections.delete.confirm")}
          busy={deleteBusy}
          onCancel={() => !deleteBusy && setDeleting(null)}
          onConfirm={() => void confirmDelete(deleting)}
        />
      )}
      {discovering && (
        <DiscoverDialog
          vault={vault}
          saved={rows}
          onClose={() => setDiscovering(false)}
          onSaved={(saved) => {
            saved.forEach(data.upsert);
            notify(t("database.connections.discover.savedToast", { count: saved.length }), "success");
          }}
        />
      )}
    </SidePanelLayout>
  );
}
