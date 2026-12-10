import { lazy, Suspense } from "react";
import { useConnection } from "@/hooks/useAllConnections";
import { useSessionStore } from "@/stores/sessionStore";

const DesktopView = lazy(() =>
  import("@/components/desktop/DesktopView").then((m) => ({ default: m.DesktopView })),
);

export function RemoteDesktopPane({ sessionId, connectionId, visible, active, mobile = false }: {
  sessionId: string; connectionId: string; visible: boolean; active: boolean; mobile?: boolean;
}) {
  const connection = useConnection(connectionId);
  const ready = useSessionStore((s) => !!s.sessions.find((x) => x.id === sessionId)?.everConnected);
  if (!connection || !ready) return null;
  return (
    <Suspense fallback={null}>
      <DesktopView sessionId={sessionId} visible={visible} active={active} compact={mobile} />
    </Suspense>
  );
}
