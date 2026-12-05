import { useTranslation } from "react-i18next";
import { useDatabaseStore } from "@/stores/databaseStore";
import { objectRef, type SchemaObject } from "@/lib/database/schemaObjects";
import type { TableRef } from "@/lib/database/sql";
import { writeClipboard } from "@/utils/clipboard";
import type { ActionChoice } from "./ExportControls";

type Landing = "query" | "results";

export function useObjectChoices(sessionId: string, connected: boolean, onOpened?: (view: Landing) => void) {
  const { t } = useTranslation();
  const openTable = useDatabaseStore((s) => s.openTable);
  const openDefinition = useDatabaseStore((s) => s.openDefinition);

  const openTableChoice = (table: TableRef, database: string | null): ActionChoice => ({
    key: "open",
    label: t("database.export.openTable"),
    icon: "lucide:play",
    run: () => { void openTable(sessionId, table, "data", database); onOpened?.("results"); },
  });

  const showDefinition = (object: SchemaObject, database: string | null) => {
    const ref = objectRef(object);
    if (!ref || !connected) return;
    void openDefinition(sessionId, database, ref);
    onOpened?.("query");
  };

  const objectChoices = (object: SchemaObject, database: string | null): ActionChoice[] => [
    {
      key: "definition",
      label: t("database.workspace.explorer.showDefinition"),
      icon: "lucide:code",
      disabledReason: connected ? undefined : t("database.workspace.status.disconnected"),
      run: () => showDefinition(object, database),
    },
    { key: "copy", label: t("database.workspace.explorer.copyName"), icon: "lucide:copy", run: () => void writeClipboard(object.node.name) },
    ...(object.kind === "trigger" ? [openTableChoice({ schema: object.schema, table: object.node.table }, database)] : []),
  ];

  return { openTableChoice, objectChoices, showDefinition };
}
