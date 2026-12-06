import { useEffect } from "react";
import { useDatabaseStore } from "@/stores/databaseStore";

export function useLoadSchemas(sessionId: string, connected: boolean, databases: readonly (string | null)[]) {
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  const key = JSON.stringify(databases);
  useEffect(() => {
    if (!connected) return;
    for (const database of JSON.parse(key) as (string | null)[]) void loadSchema(sessionId, database);
  }, [connected, key, loadSchema, sessionId]);
}
