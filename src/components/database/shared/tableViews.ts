import { useTranslation } from "react-i18next";
import type { PillOption } from "@/components/shared/Pills";
import { activeTab, tableKind, type DbSessionState } from "@/stores/databaseStore";
import type { DbTableView } from "@/stores/databaseWorkbenchStore";

const TABLE_VIEWS: { value: DbTableView; icon: string }[] = [
  { value: "data", icon: "lucide:rows-3" },
  { value: "structure", icon: "lucide:list-tree" },
  { value: "ddl", icon: "lucide:code" },
  { value: "relations", icon: "lucide:waypoints" },
];

export const tabShowsView = (session: DbSessionState) => {
  const { table, database } = activeTab(session);
  return !!table && tableKind(session, database, table) === "view";
};

export function useTableViewOptions(session: DbSessionState): PillOption<DbTableView>[] {
  const { t } = useTranslation();
  const view = tabShowsView(session);
  return TABLE_VIEWS.map((v) => ({
    ...v,
    label: t(`database.table.views.${v.value}`),
    ...(v.value === "relations" && view ? { disabled: true, title: t("database.table.relations.viewHasNone") } : {}),
  }));
}
