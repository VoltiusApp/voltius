import { useTranslation } from "react-i18next";
import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { toolChoices, type DbToolTarget } from "@/lib/database/tools";
import type { TableRef } from "@/lib/database/sql";
import type { ActionChoice } from "../shared/ExportControls";

export type TableTarget = { table: TableRef; database: string | null };
export type DatabaseTarget = { database: string | null };
export type SchemaTarget = { database: string | null; schema: string };

const targetKind = (target: TableTarget | SchemaTarget | DatabaseTarget): DbToolTarget =>
  "table" in target ? "table" : "schema" in target ? "schema" : "database";

export function useToolChoices(sessionId: string, session: DbSessionState | undefined, readOnly: boolean, connected: boolean, mobile: boolean) {
  const { t } = useTranslation();
  const openTool = useDatabaseStore((s) => s.openTool);
  /** `where` defaults to the target's kind; "any" lists every tool, as the Tools menu does. */
  return (target?: TableTarget | SchemaTarget | DatabaseTarget, where: DbToolTarget | "any" | undefined = target && targetKind(target)): ActionChoice[] => (session
    ? toolChoices(
      t,
      { engine: session.engine, readOnly, connected, mobile },
      (kind) => openTool(sessionId, kind, target),
      where === "any" ? undefined : where,
    )
    : []);
}
