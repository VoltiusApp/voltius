import { lazy, Suspense } from "react";
import { useConnection } from "@/hooks/useAllConnections";
import { useSessionStore } from "@/stores/sessionStore";

const DatabaseWorkspace = lazy(() =>
  import("@/components/database/DatabaseWorkspace").then((m) => ({ default: m.DatabaseWorkspace })),
);
const MobileDatabaseScreen = lazy(() =>
  import("@/components/database/mobile/MobileDatabaseScreen").then((m) => ({ default: m.MobileDatabaseScreen })),
);

/** Desktop waits for the first connect under the connection overlay; the mobile screen shows its own states. */
export function DatabasePane({ sessionId, connectionId, mobile = false, statusBarVisible = false }: {
  sessionId: string; connectionId: string; mobile?: boolean; statusBarVisible?: boolean;
}) {
  const connection = useConnection(connectionId);
  const ready = useSessionStore((s) => mobile || !!s.sessions.find((x) => x.id === sessionId)?.everConnected);
  if (!connection || !ready) return null;
  return (
    <Suspense fallback={null}>
      {mobile
        ? <MobileDatabaseScreen sessionId={sessionId} connection={connection} />
        : <DatabaseWorkspace sessionId={sessionId} connection={connection} statusBarVisible={statusBarVisible} />}
    </Suspense>
  );
}
