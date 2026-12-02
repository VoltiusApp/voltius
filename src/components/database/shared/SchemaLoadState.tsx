import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";

export function SchemaLoadState({ sessionId, session, className = "px-3 py-2 text-xs" }: {
  sessionId: string; session: DbSessionState | undefined; className?: string;
}) {
  const { t } = useTranslation();
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  return (
    <>
      {session?.schemaLoading && !session.schema && (
        <div className="flex items-center justify-center h-16"><Icon icon="lucide:loader-circle" width={16} className="animate-spin text-(--t-text-dim)" /></div>
      )}
      {session?.schemaError && (
        <div className={`${className} text-(--t-status-error)`}>
          {describeError(session.schemaError, t)}{" "}
          <button type="button" className="underline opacity-80 hover:opacity-100" onClick={() => void loadSchema(sessionId, true)}>
            {t("database.workspace.explorer.retry")}
          </button>
        </div>
      )}
    </>
  );
}
