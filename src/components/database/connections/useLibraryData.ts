import { useCallback, useEffect, useState } from "react";
import { listConnections, type SavedConnection } from "@/lib/database/profiles";

const byName = (a: SavedConnection, b: SavedConnection) => a.name.localeCompare(b.name);

/** Saved profiles of the selected vaults, with local upsert/remove after edits. */
export function useLibraryData(vault: string) {
  const [rows, setRows] = useState<SavedConnection[] | null>(null);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let active = true;
    setRows(null);
    setError("");
    listConnections(vault)
      .then((items) => {
        if (active) setRows(items);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      active = false;
    };
  }, [vault, generation]);

  const upsert = useCallback((row: SavedConnection) => {
    setRows((prev) =>
      [...(prev ?? []).filter((r) => r.scope !== row.scope || r.id !== row.id), row].sort(byName),
    );
  }, []);

  const remove = useCallback((row: SavedConnection) => {
    setRows((prev) => (prev ?? []).filter((r) => r.scope !== row.scope || r.id !== row.id));
  }, []);

  const reload = useCallback(() => setGeneration((g) => g + 1), []);

  return { rows, error, reload, upsert, remove };
}
