import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { defaultSchemaOf } from "@/lib/database/sql";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { schemaOf } from "@/stores/databaseStore";
import { useDatabaseDesignStore, useDesign } from "@/stores/databaseDesignStore";
import { TableDesigner } from "../../designer/TableDesigner";
import { DesktopOnlyNote } from "../shared/ToolFrame";
import { toolDatabase } from "../shared/toolDatabase";
import type { ToolViewProps } from "../ToolTabView";

export function NewTableTool({ sessionId, session, tab, connection, layout }: ToolViewProps) {
  const { t } = useTranslation();
  const create = useDatabaseDesignStore((s) => s.create);
  const designed = !!useDesign(tab.id);
  const mobile = layout === "mobile";
  const { engine } = session;
  const schema = tab.tool?.schema ?? defaultSchemaOf(engine, schemaOf(session, tab.database).tree)
    ?? DATABASE_ENGINE[engine].defaultSchema ?? toolDatabase(session, tab) ?? "";
  useEffect(() => {
    if (!mobile && !designed) create(tab.id, engine, schema);
  }, [mobile, designed, create, tab.id, engine, schema]);
  if (mobile) return <DesktopOnlyNote data-db-new-table-desktop-only text={t("database.design.reason.mobile")} />;
  return <TableDesigner sessionId={sessionId} tabId={tab.id} session={session} connection={connection} />;
}
