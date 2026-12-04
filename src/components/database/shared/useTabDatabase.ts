import { useTranslation } from "react-i18next";
import { activeDatabase, activeTab, closeGuard, dbKey, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import type { FormSelectOption } from "@/components/shared/FormSelect";
import { databaseChoices } from "./databaseEntries";

/** The active query tab's database picker, keyed by `dbKey`; `locked` is why it can't change now. */
export function useTabDatabase(sessionId: string, session: DbSessionState) {
  const { t } = useTranslation();
  const setTabDatabase = useDatabaseStore((s) => s.setTabDatabase);
  const tab = activeTab(session);
  const current = activeDatabase(session);
  const guard = closeGuard(tab);
  const choices = databaseChoices(session.engine, session.databases, current);
  const options: FormSelectOption[] | null = choices?.map(({ database, name, available }) => {
    const shown = name ?? t("database.workspace.toolbar.serverDefault");
    return {
      value: dbKey(database),
      label: available ? shown : t("database.workspace.toolbar.databaseUnavailable", { name: shown }),
      disabled: !available,
    };
  }) ?? null;
  return {
    options,
    value: dbKey(current),
    locked: guard ? t(`database.workspace.toolbar.databaseLocked.${guard}`) : null,
    pick: (value: string) => setTabDatabase(sessionId, tab.id, choices?.find((c) => dbKey(c.database) === value)?.database ?? null),
  };
}
