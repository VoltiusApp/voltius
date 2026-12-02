// Database switcher in the explorer header. Choosing another database opens a
// NEW session on the same saved profile (databaseOverride); a database that is
// already open is focused instead. Unsaved sessions only show their database.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import i18n from "@/i18n";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { listConnections, type SavedConnection } from "@/lib/database/profiles";
import { useDatabases } from "@/stores/databaseCatalogStore";
import { useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { notifyError } from "@/utils/notifyError";
import { openSavedConnection, PasswordRequiredError } from "../../connections/openConnection";
import { PromptModal } from "../PromptModal";
import { useSessionHost } from "../sessionHost";
import { useLiveLoadable } from "./catalogLoaders";
import { errorText } from "./objectActions";

type Saved = NonNullable<WorkbenchSession["saved"]>;

async function savedRow(saved: Saved): Promise<SavedConnection> {
  const rows = await listConnections(saved.scope);
  const row = rows.find((r) => r.id === saved.id && r.scope === saved.scope);
  if (!row) throw Error(i18n.t("database.workbench.explorer.switcher.profileMissing"));
  return row;
}

function openSessionFor(saved: Saved, database: string) {
  return useDatabaseWorkbench
    .getState()
    .sessions.find(
      (s) => s.saved?.id === saved.id && s.saved.scope === saved.scope && s.database === database,
    );
}

function Label({ session, children }: { session: WorkbenchSession; children?: React.ReactNode }) {
  return (
    <>
      <Icon icon="lucide:database" width={14} className="shrink-0 text-(--t-text-dim)" />
      <span className="truncate font-semibold text-(--t-text-primary)">
        {session.database || session.name}
      </span>
      {children}
    </>
  );
}

export function DatabaseSwitcher({ session }: { session: WorkbenchSession }) {
  const { t } = useTranslation();
  const host = useSessionHost();
  const menu = useContextMenu();
  const saved = session.saved;
  const switchable = !!saved && session.engine !== "sqlite";
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<{ database: string; error?: string } | null>(null);

  const open = async (database: string, password?: string) => {
    if (!saved) return;
    const existing = openSessionFor(saved, database);
    if (existing) return useDatabaseWorkbench.getState().setActiveSession(existing.id);
    setBusy(true);
    try {
      const opened = await openSavedConnection(await savedRow(saved), {
        databaseOverride: database,
        writable: session.writable,
        password,
      });
      setPrompt(null);
      host.attach(opened, { environment: session.environment, color: session.color });
    } catch (error) {
      if (error instanceof PasswordRequiredError) setPrompt({ database });
      else if (password !== undefined) setPrompt({ database, error: errorText(error) });
      else notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  if (!switchable)
    return (
      <span className="flex items-center gap-1.5 h-7 px-2 min-w-0 flex-1 text-[13px]" title={session.database}>
        <Label session={session} />
      </span>
    );

  return (
    <>
      <button
        type="button"
        aria-haspopup="menu"
        disabled={busy}
        title={t("database.workbench.explorer.switcher.title")}
        onClick={(e) => menu.openAt(e.currentTarget.getBoundingClientRect())}
        className="flex items-center gap-1.5 h-7 px-2 min-w-0 flex-1 rounded-md text-[13px] hover:bg-(--t-bg-card-hover) disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-(--t-accent)"
      >
        <Label session={session}>
          <Icon
            icon={busy ? "lucide:loader-circle" : "lucide:chevrons-up-down"}
            width={12}
            className={`shrink-0 text-(--t-text-dim) ${busy ? "animate-spin" : ""}`}
          />
        </Label>
      </button>
      {menu.pos && (
        <SwitcherMenu
          session={session}
          pos={menu.pos}
          onClose={menu.close}
          onPick={(database) => void open(database)}
        />
      )}
      {prompt && (
        <PromptModal
          secret
          title={t("database.workbench.explorer.switcher.passwordTitle", { database: prompt.database })}
          message={t("database.workbench.explorer.switcher.passwordMessage", { name: session.name })}
          label={t("database.workbench.explorer.switcher.password")}
          confirmLabel={t("database.workbench.explorer.switcher.connect")}
          validate={() => null}
          busy={busy}
          error={prompt.error}
          onSubmit={(password) => void open(prompt.database, password)}
          onCancel={() => setPrompt(null)}
        />
      )}
    </>
  );
}

function SwitcherMenu({
  session,
  pos,
  onClose,
  onPick,
}: {
  session: WorkbenchSession;
  pos: { x: number; y: number };
  onClose: () => void;
  onPick: (database: string) => void;
}) {
  const { t } = useTranslation();
  const databases = useLiveLoadable(useDatabases(session));
  let items: ContextMenuItem[];
  if (databases.data)
    items = databases.data.map((database) => ({
      label: database,
      icon: database === session.database ? "lucide:check" : "lucide:database",
      hint: database === session.database ? t("database.workbench.explorer.switcher.current") : undefined,
      onClick: () => onPick(database),
    }));
  else
    items = [
      {
        label: databases.error ?? t("database.shared.loading"),
        icon: databases.error ? "lucide:circle-alert" : "lucide:loader-circle",
        disabledReason: databases.error ?? t("database.shared.loading"),
      },
    ];
  return (
    <ContextMenu
      pos={pos}
      onClose={onClose}
      header={{ title: t("database.workbench.explorer.switcher.header"), subtitle: session.name }}
      items={items}
    />
  );
}
