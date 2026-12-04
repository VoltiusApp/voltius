import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { describeError } from "@/services/backendErrors";
import { activeDatabase, activeTab, closeGuard, dbKey, schemaOf, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import type { FormSelectOption } from "@/components/shared/FormSelect";
import { databaseChoices } from "./databaseEntries";

/** Why the active tab's database can't be used: its schema failed to load, or a complete listing lacks it. */
function unavailableReason(t: TFunction, session: DbSessionState): string | null {
  const database = activeDatabase(session);
  const { error } = schemaOf(session, database);
  if (error) return describeError(error, t);
  const list = session.databases;
  return database !== null && list?.complete && !list.names.includes(database) ? t("database.workspace.toolbar.databaseGone", { name: database }) : null;
}

/** The active query tab's database picker, keyed by `dbKey`; `locked` is why it can't change now, `unavailable` why its database can't be used. */
export function useTabDatabase(sessionId: string, session: DbSessionState) {
  const { t } = useTranslation();
  const setTabDatabase = useDatabaseStore((s) => s.setTabDatabase);
  const tab = activeTab(session);
  const current = activeDatabase(session);
  const guard = closeGuard(tab);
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
    unavailable: unavailableReason(t, session),
    pick: (value: string) => setTabDatabase(sessionId, tab.id, choices?.find((c) => dbKey(c.database) === value)?.database ?? null),
  };
}
