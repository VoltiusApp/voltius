import { Fragment } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import { activeTab, hasOwnSchema, schemaOf, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { databaseEntries } from "./databaseEntries";
import { useTabDatabase } from "./useTabDatabase";

export function SchemaLoadState({ sessionId, session, database, className = "px-3 py-2 text-xs" }: {
  sessionId: string; session: DbSessionState | undefined; database: string | null; className?: string;
}) {
  const { t } = useTranslation();
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  const schema = session && schemaOf(session, database);
  return (
    <>
      {schema?.loading && !schema.tree && (
        <div className="flex items-center justify-center h-16"><Icon icon="lucide:loader-circle" width={16} className="animate-spin text-(--t-text-dim)" /></div>
      )}
      {schema?.error && (
        <LoadError className={className} message={describeError(schema.error, t)} onRetry={() => void loadSchema(sessionId, database, true)} />
      )}
    </>
  );
}

export function DatabaseListError({ sessionId, session, className }: { sessionId: string; session: DbSessionState; className: string }) {
  const { t } = useTranslation();
  const reloadSchemas = useDatabaseStore((s) => s.reloadSchemas);
  const failed = !databaseEntries(session.engine, session.databases) && !hasOwnSchema(session)
    && (!!session.databasesError || session.databases?.complete === false);
  if (!failed) return null;
  return <LoadError className={className} message={t("database.workspace.explorer.listFailed")} onRetry={() => void reloadSchemas(sessionId)} />;
}

/** The active tab's database can't be used; a query tab offers to pick another, a table tab can't change its database. */
export function TabDatabaseError({ sessionId, session, className, onPick }: {
  sessionId: string; session: DbSessionState; className: string; onPick?: () => void;
}) {
  const { t } = useTranslation();
  const { options, unavailable, retry } = useTabDatabase(sessionId, session);
  if (!unavailable) return null;
  const pick = onPick && options && !activeTab(session).table ? { label: t("database.workspace.toolbar.pickDatabase"), run: onPick } : undefined;
  return <LoadError className={className} message={unavailable} action={pick} onRetry={retry ?? undefined} />;
}

function LoadError({ className, message, onRetry, action }: {
  className: string; message: string; onRetry?: () => void; action?: { label: string; run: () => void };
}) {
  const { t } = useTranslation();
  const actions = [...(action ? [action] : []), ...(onRetry ? [{ label: t("common.action.retry"), run: onRetry }] : [])];
  return (
    <div className={`${className} text-(--t-status-error)`}>
      {message}
      {actions.map(({ label, run }) => (
        <Fragment key={label}>
          {" "}
          <button type="button" className="underline opacity-80 hover:opacity-100" onClick={run}>{label}</button>
        </Fragment>
      ))}
    </div>
  );
}
