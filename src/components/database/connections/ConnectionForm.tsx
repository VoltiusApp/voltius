import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { PanelHeader, PanelShell } from "@/components/shared/Panel";
import type { DatabaseSession, Profile } from "@/lib/database/client";
import type { SavedConnection } from "@/lib/database/profiles";
import type { Environment } from "@/lib/database/types";
import { useVaultStore } from "@/stores/vaultStore";
import type { LibraryMeta } from "./meta";
import { PasswordRequiredError, type OpenStep } from "./openConnection";
import { connectUnsaved, openSavedDraft, saveDraft, testDraft } from "./form/actions";
import { savesOnConnect, type FormDraft, type NewConnectionStart } from "./form/draft";
import { AdvancedSection } from "./form/AdvancedSection";
import { ConnectionSection } from "./form/ConnectionSection";
import { CredentialsSection } from "./form/CredentialsSection";
import { FormFooter, type FormStatus } from "./form/FormFooter";
import { OrganizationSection } from "./form/OrganizationSection";
import { ServerSection } from "./form/ServerSection";
import { SqliteSection } from "./form/SqliteSection";
import { TransportSection } from "./form/TransportSection";
import type { SectionProps } from "./form/types";

export interface ConnectionFormProps {
  vault: string;
  editing: SavedConnection | null;
  initial: FormDraft;
  start?: NewConnectionStart;
  folders: string[];
  tags: string[];
  onClose: () => void;
  /** `closed` is true when the user only saved (the panel closes). */
  onSaved: (row: SavedConnection, closed: boolean) => void;
  onOpened: (session: DatabaseSession, meta: { environment: Environment; color?: string }) => void;
  onDelete: (row: SavedConnection) => void;
}

type Busy = "save" | "connect" | "test" | null;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function useVaultOptions(vault: string, scope: string) {
  const vaults = useVaultStore((s) => s.vaults);
  const ids: string[] = JSON.parse(vault);
  const label = (value: string) =>
    (JSON.parse(value) as string[]).map((id) => vaults.find((v) => v.id === id)?.name ?? id).join(", ");
  const options = ids.map((id) => JSON.stringify([id])).map((value) => ({ value, label: label(value) }));
  return options.some((o) => o.value === scope) ? options : [...options, { value: scope, label: label(scope) }];
}

export function ConnectionForm(props: ConnectionFormProps) {
  const { onClose, onSaved, onOpened } = props;
  const { t } = useTranslation();
  const [draft, setDraft] = useState(props.initial);
  // A profile saved by "Save and connect" stays the edited row even when opening it fails.
  const [editing, setEditing] = useState(props.editing);
  const [busy, setBusy] = useState<Busy>(null);
  const [status, setStatus] = useState<FormStatus | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const vaultOptions = useVaultOptions(props.vault, draft.scope);
  const sqlite = draft.profile.engine === "sqlite";

  useEffect(() => {
    alive.current = true;
    const target = props.start === "url" ? urlRef : nameRef;
    requestAnimationFrame(() => target.current?.focus());
    return () => {
      alive.current = false;
    };
  }, [props.start]);

  const update = useCallback((patch: Partial<FormDraft>) => setDraft((d) => ({ ...d, ...patch })), []);
  const updateProfile = useCallback(
    (patch: Partial<Profile>) => setDraft((d) => ({ ...d, profile: { ...d.profile, ...patch } })),
    [],
  );
  const updateMeta = useCallback(
    (patch: Partial<LibraryMeta>) => setDraft((d) => ({ ...d, meta: { ...d.meta, ...patch } })),
    [],
  );
  const onError = useCallback((text: string) => setStatus(text ? { tone: "error", text } : null), []);
  const progress = (step: OpenStep) =>
    alive.current &&
    setStatus({
      tone: "connecting",
      text: step.kind === "ssh"
        ? t("database.connections.progress.ssh", { host: step.host })
        : t("database.connections.progress.database"),
    });

  async function run(kind: Exclude<Busy, null>, task: () => Promise<FormStatus | null>) {
    if (busy) return;
    setBusy(kind);
    setStatus(null);
    try {
      const next = await task();
      if (alive.current) setStatus(next);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof PasswordRequiredError) passwordRef.current?.focus();
      setStatus({ tone: "error", text: message(e) });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  const save = () =>
    run("save", async () => {
      const row = await saveDraft(draft, editing);
      if (row && alive.current) onSaved(row, true);
      return null;
    });

  async function saveBeforeConnect(): Promise<SavedConnection | null | undefined> {
    if (!savesOnConnect(draft, editing)) return editing ?? undefined;
    const row = await saveDraft(draft, editing);
    if (!row || !alive.current) return null;
    setEditing(row);
    setDraft((d) => ({ ...d, name: row.name, pickFile: false, password: d.remember ? "" : d.password }));
    onSaved(row, false);
    return row;
  }

  const connectNow = () =>
    run("connect", async () => {
      const row = await saveBeforeConnect();
      if (row === null) return null;
      const session = row ? await openSavedDraft(row, draft, progress) : await connectUnsaved(draft, progress);
      if (session) onOpened(session, { environment: draft.meta.environment, color: draft.meta.color || undefined });
      return null;
    });

  const test = () =>
    run("test", async () => {
      const { serverVersion, elapsedMs } = await testDraft(draft, editing, progress);
      return { tone: "connected", text: t("database.connections.test.ok", { version: serverVersion, ms: elapsedMs }) };
    });

  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape" && !busy) {
      e.stopPropagation();
      onClose();
    } else if (mod && e.key === "Enter") {
      e.preventDefault();
      void connectNow();
    } else if (mod && (e.key === "s" || e.key === "S")) {
      e.preventDefault();
      void save();
    }
  }

  const sectionProps: SectionProps = { draft, editing, update, updateProfile, updateMeta, onError };
  return (
    <PanelShell>
      <PanelHeader
        icon="lucide:database"
        title={editing ? t("database.connections.form.editTitle") : t("database.connections.form.newTitle")}
        subtitle={editing ? <span className="text-xs text-(--t-text-dim) truncate">{editing.name}</span> : undefined}
        onClose={() => !busy && onClose()}
      />
      <form
        aria-label={t("database.connections.form.label")}
        className="flex-1 min-h-0 flex flex-col"
        onKeyDown={onKeyDown}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void connectNow();
        }}
      >
        <fieldset disabled={!!busy} className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
          <ConnectionSection {...sectionProps} vaultOptions={vaultOptions} urlRef={urlRef} nameRef={nameRef} openPgpass={props.start === "pgpass"} />
          {sqlite ? (
            <SqliteSection {...sectionProps} />
          ) : (
            <>
              <ServerSection {...sectionProps} />
              <CredentialsSection {...sectionProps} passwordRef={passwordRef} />
              <TransportSection {...sectionProps} />
              <AdvancedSection {...sectionProps} />
            </>
          )}
          <OrganizationSection {...sectionProps} folders={props.folders} tags={props.tags} />
        </fieldset>
        <FormFooter
          busy={busy}
          status={status}
          sqlite={sqlite}
          editing={editing}
          savesOnConnect={savesOnConnect(draft, editing)}
          isNewSqlite={sqlite && !editing}
          onSave={() => void save()}
          onTest={() => void test()}
          onDelete={props.onDelete}
        />
      </form>
    </PanelShell>
  );
}
