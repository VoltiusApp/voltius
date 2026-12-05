import { useTranslation } from "react-i18next";
import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { toolChoices } from "@/lib/database/tools";
import type { TableRef } from "@/lib/database/sql";
import type { ActionChoice } from "../shared/ExportControls";

export type TableTarget = { table: TableRef; database: string | null };

export function useToolChoices(sessionId: string, session: DbSessionState | undefined, readOnly: boolean, connected: boolean) {
  const { t } = useTranslation();
  const openTool = useDatabaseStore((s) => s.openTool);
  return (target?: TableTarget): ActionChoice[] => (session
    ? toolChoices(t, { engine: session.engine, readOnly, connected }, (kind) => openTool(sessionId, kind, target))
    : []);
}
