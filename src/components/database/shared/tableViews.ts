import { useTranslation } from "react-i18next";
import type { PillOption } from "@/components/shared/Pills";
import type { DbTableView } from "@/stores/databaseWorkbenchStore";

const TABLE_VIEWS: { value: DbTableView; icon: string }[] = [
  { value: "data", icon: "lucide:rows-3" },
  { value: "structure", icon: "lucide:list-tree" },
  { value: "ddl", icon: "lucide:code" },
];

export function useTableViewOptions(): PillOption<DbTableView>[] {
  const { t } = useTranslation();
  return TABLE_VIEWS.map((v) => ({ ...v, label: t(`database.table.views.${v.value}`) }));
}
