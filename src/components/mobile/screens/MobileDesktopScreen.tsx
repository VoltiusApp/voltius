import { useConnection } from "@/hooks/useAllConnections";
import { useSessionStore } from "@/stores/sessionStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import { useLeaveWhenSessionGone } from "@/components/mobile/useLeaveWhenSessionGone";
import { SessionConnectionOverlay } from "@/components/terminal/SessionView";
import { RemoteDesktopPane } from "@/components/panes/RemoteDesktopPane";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { protocolLabel } from "@/utils/connectionType";

export function MobileDesktopScreen({ sessionId, connectionId, active }: { sessionId: string; connectionId: string; active: boolean }) {
  const session = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId));
  const connection = useConnection(connectionId);
  const pop = useMobileNavStore((s) => s.pop);
  useLeaveWhenSessionGone(sessionId, !session);

  return (
    <div
      data-mobile-desktop={sessionId}
      className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)"
      style={{ paddingBottom: "var(--vt-safe-bottom)" }}
    >
      <MobileScreenHeader
        title={connection ? connectionDisplayName(connection) : session?.connectionName ?? ""}
        subtitle={connection && `${protocolLabel(connection)} · ${connection.host}:${connection.port}`}
        onBack={pop}
      />
      <div className="relative flex-1 min-h-0">
        {session && <SessionConnectionOverlay session={session} banner />}
        <RemoteDesktopPane mobile sessionId={sessionId} connectionId={connectionId} visible={active} active={active} />
      </div>
    </div>
  );
}
