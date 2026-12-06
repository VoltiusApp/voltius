import type { DatabaseEngine } from "@/types";
import type { DbRestoreOptions, DbRestorePreview } from "@/services/database";
import { formatNumber } from "@/utils/localeFormat";
import { DATABASE_ENGINE } from "./engines";
import { firstReason } from "./tools";

export interface RestoreChoices { transaction: boolean; stopOnError: boolean; preview: DbRestorePreview | null }

/** A script that manages its own transactions can't run inside one. */
export const restoreOptions = ({ transaction, stopOnError, preview }: RestoreChoices): DbRestoreOptions => ({
  transaction: transaction && preview?.managesTransactions == null,
  stopOnError,
});

export interface RestoreReadiness {
  readOnly: boolean;
  connected: boolean;
  noDatabase: boolean;
  busy: boolean;
  inspecting: boolean;
  file: boolean;
  statements: number;
}

export const restoreBlocker = (state: RestoreReadiness) => firstReason("database.restore.blocked", {
  readOnly: state.readOnly,
  disconnected: !state.connected,
  noDatabase: state.noDatabase,
  busy: state.busy,
  inspecting: state.inspecting,
  noFile: !state.file,
  empty: state.statements === 0,
});

export interface RestoreWarning { key: string; values: Record<string, string> }

/** What in the script may land somewhere other than `target`, the database it restores into. */
export function restoreWarnings(preview: DbRestorePreview | null, engine: DatabaseEngine, database: string | null, target: string): RestoreWarning[] {
  if (!preview) return [];
  const warnings: RestoreWarning[] = [];
  if (preview.dumpEngine && preview.dumpEngine !== engine) {
    warnings.push({ key: "database.restore.otherEngine", values: { engine: DATABASE_ENGINE[preview.dumpEngine].label, target: DATABASE_ENGINE[engine].label } });
  }
  if (preview.dumpDatabase && database !== null && preview.dumpDatabase !== database) {
    warnings.push({ key: "database.restore.otherDatabase", values: { database: preview.dumpDatabase, target } });
  }
  if (preview.usesDatabase !== null) {
    warnings.push({ key: "database.restore.usesDatabase", values: { n: formatNumber(preview.usesDatabase) } });
  }
  return warnings;
}
