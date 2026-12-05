import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import { activeDatabase, activeTab, closeGuard, dbKey, schemaOf, useDatabaseStore, useDbConnected, type DbSessionState } from "@/stores/databaseStore";
import type { FormSelectOption } from "@/components/shared/FormSelect";
import { databaseChoices } from "./databaseEntries";

export const useSchemaTree = (sessionId: string, database: string | null) =>
  useDatabaseStore((s) => {
    const session = s.sessions[sessionId];
    return session ? schemaOf(session, database).tree : null;
  });

export function useConnectionBlock(sessionId: string): string | null {
  const { t } = useTranslation();
  return useDbConnected(sessionId) ? null : t("database.table.needsConnection");
}

/** The active query tab's database picker, keyed by `dbKey`; `locked` is why it can't change now, `unavailable` why its
 * database can't be used, `retry` reloads its schema when that is why. */
export function useTabDatabase(sessionId: string, session: DbSessionState) {
  const { t } = useTranslation();
  const setTabDatabase = useDatabaseStore((s) => s.setTabDatabase);
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  const tab = activeTab(session);
  const current = activeDatabase(session);
  const guard = closeGuard(tab);
  const { error } = schemaOf(session, current);
  const list = session.databases;
  const gone = current !== null && !!list?.complete && !list.names.includes(current);
  const choices = databaseChoices(session.engine, session.databases, current);
  const options: FormSelectOption[] | null = choices?.map(({ database, name, available }) => ({
    value: dbKey(database),
    label: name ?? t("database.workspace.toolbar.serverDefault"),
    sublabel: available ? undefined : t("database.workspace.toolbar.unavailable"),
    disabled: !available,
  })) ?? null;
  return {
    options,
    value: dbKey(current),
    locked: guard ? t(`database.workspace.toolbar.databaseLocked.${guard}`) : null,
    unavailable: error ? describeError(error, t) : gone ? t("database.workspace.toolbar.databaseGone", { name: current ?? "" }) : null,
    retry: error ? () => void loadSchema(sessionId, current, true) : null,
    pick: (value: string) => setTabDatabase(sessionId, tab.id, choices?.find((c) => dbKey(c.database) === value)?.database ?? null),
  };
}
