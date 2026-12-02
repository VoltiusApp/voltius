// Every user/role change goes through here: SQL preview (password masked),
// explicit confirmation (typed name for drops on production), execution
// through the session queue.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { principalStatements } from "@/lib/database/metadata";
import type { PrincipalChange } from "@/lib/database/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ConfirmSqlModal } from "../../ConfirmSqlModal";
import { errorMessage, executeStatements, notify } from "../toolActions";
import { maskChange } from "./usersModel";

function statementsFor(session: WorkbenchSession, change: PrincipalChange): { sql: string[]; error: string | null } {
  try {
    return { sql: principalStatements(session.engine, change), error: null };
  } catch (e) {
    return { sql: [], error: errorMessage(e) };
  }
}

export function ChangeConfirm({
  session, change, onDone, onCancel,
}: {
  session: WorkbenchSession;
  change: PrincipalChange;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useMemo(() => statementsFor(session, maskChange(change)), [session, change]);
  const destructive = change.kind === "drop" || change.kind === "revoke" || change.kind === "remove-member";

  const run = async () => {
    const { sql, error: buildError } = statementsFor(session, change);
    if (buildError || !sql.length) {
      setError(buildError ?? t("database.tools.users.nothingToRun"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const summary = await executeStatements(session, t(`database.tools.users.changes.${change.kind}`), sql);
      if (summary.failures.length) {
        setError(summary.failures[0].error);
        return;
      }
      void notify(t("database.tools.users.applied", { name: change.name }));
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmSqlModal
      tone={destructive ? "danger" : "primary"}
      title={t(`database.tools.users.changes.${change.kind}`)}
      message={t("database.tools.users.confirmMessage", { name: change.name, count: preview.sql.length })}
      statements={preview.sql}
      confirmLabel={t("database.tools.users.execute")}
      typeToConfirm={session.environment === "production" && change.kind === "drop" ? change.name : undefined}
      busy={busy}
      error={error ?? preview.error}
      onConfirm={() => void run()}
      onCancel={onCancel}
    />
  );
}
