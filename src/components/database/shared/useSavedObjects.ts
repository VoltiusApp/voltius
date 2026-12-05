import { useMemo } from "react";
import { useDbSession } from "@/stores/databaseStore";
import { hostObjects, useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { savedObject, type SavedObject } from "@/lib/database/savedObjects";

export function useSavedObjects(sessionId: string): { pinned: SavedObject[]; recent: SavedObject[] } {
  const session = useDbSession(sessionId);
  const { pinned, recent } = useDatabaseWorkbenchStore((s) => hostObjects(s.objects, session?.hostId ?? null));
  return useMemo(
    () => ({ pinned: pinned.map((k) => savedObject(session, k)), recent: recent.map((k) => savedObject(session, k)) }),
    // Resolving reads only these parts of the session, not its tabs.
    [session?.schemas, session?.objectNames, session?.databases, pinned, recent],
  );
}
