// Pending grid edits of one table tab: SQL preview, transaction-aware apply
// through the session queue, and the unsaved-work marker for the shell.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { applyEdits } from "@/lib/database/client";
import type { TableInfo } from "@/lib/database/catalog";
import { previewEdits, type Cell } from "@/lib/database/gridEdits";
import { emptyChanges, hasChanges, toGridEdits, type PendingChanges } from "@/components/database/grid/pendingChanges";
import { findSession, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { beforeExecute, track } from "../sessionActions";
import { notify } from "../results/notify";
import type { SqlPreview } from "./DataToolbar";
import { errorText } from "./tableSupport";
import { setUnsaved } from "./unsavedRegistry";

interface Input {
  session: WorkbenchSession;
  table: TableInfo | null;
  rows: Cell[][];
  tabId: string;
  /**
   * The pending edits, owned by the caller (`usePendingChanges`) because the
   * table structure it shows depends on whether edits are pending.
   */
  pending: PendingState;
  /** Called after the edits were written (reload the rows). */
  onApplied: () => void;
}

export type PendingState = [PendingChanges, (next: PendingChanges) => void];

/** State of the pending grid edits of one table tab. */
export function usePendingChanges(): PendingState {
  return useState<PendingChanges>(emptyChanges);
}

export function useDataEditing({ session, table, rows, tabId, pending, onApplied }: Input) {
  const { t } = useTranslation();
  const [changes, setChanges] = pending;
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setUnsaved(tabId, hasChanges(changes), "data"), [tabId, changes]);
  // Pending edits live in this component; once it unmounts they are gone.
  useEffect(() => () => setUnsaved(tabId, false, "data"), [tabId]);

  const preview = useCallback((): SqlPreview => {
    try {
      const edits = toGridEdits(changes, rows);
      return { statements: table ? previewEdits(session.engine, table, edits) : [], error: null };
    } catch (e) {
      return { statements: [], error: errorText(e) };
    }
  }, [changes, rows, table, session.engine]);

  /** Resolves true when the edits were written. */
  const apply = useCallback(async (): Promise<boolean> => {
    const edits = toGridEdits(changes, rows);
    if (!table || !edits.length || applying) return false;
    setApplying(true);
    setError(null);
    try {
      const sql = previewEdits(session.engine, table, edits).join("\n");
      let joined = false;
      await track(
        session,
        t("database.table.data.applyLabel", { table: table.name }),
        async () => {
          await beforeExecute(session.id, sql);
          joined = findSession(session.id)?.transaction.open ?? false;
          await applyEdits(session, table, edits, joined);
        },
        () => edits.length,
      );
      setChanges(emptyChanges());
      notify(t(joined ? "database.table.data.appliedInTransaction" : "database.table.data.applied", { count: edits.length }));
      onApplied();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setApplying(false);
    }
  }, [changes, setChanges, rows, table, applying, session, t, onApplied]);

  const discard = useCallback(() => {
    setChanges(emptyChanges());
    setError(null);
  }, [setChanges]);

  return { changes, setChanges, applying, error, clearError: () => setError(null), preview, apply, discard };
}
