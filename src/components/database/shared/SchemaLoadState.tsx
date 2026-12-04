import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import { schemaOf, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";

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

export function LoadError({ className, message, onRetry }: { className: string; message: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={`${className} text-(--t-status-error)`}>
      {message}{" "}
      <button type="button" className="underline opacity-80 hover:opacity-100" onClick={onRetry}>
        {t("common.action.retry")}
      </button>
    </div>
  );
}
