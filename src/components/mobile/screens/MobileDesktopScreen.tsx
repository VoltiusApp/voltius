import { useConnection } from "@/hooks/useAllConnections";
import { useSessionStore } from "@/stores/sessionStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useUIStore } from "@/stores/uiStore";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import MobileExtraKeysRow from "@/components/mobile/MobileExtraKeysRow";
import MobileKeysDrawer from "@/components/mobile/MobileKeysDrawer";
import { useLeaveWhenSessionGone } from "@/components/mobile/useLeaveWhenSessionGone";
import { SessionConnectionOverlay } from "@/components/terminal/SessionView";
import { RemoteDesktopPane } from "@/components/panes/RemoteDesktopPane";
import { useDesktopKeys } from "@/components/desktop/useDesktopKeys";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { useHardwareKeyboard } from "@/utils/platform";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { protocolLabel, hostAndPort } from "@/utils/connectionType";

export function MobileDesktopScreen({ sessionId, connectionId, active }: { sessionId: string; connectionId: string; active: boolean }) {
  const session = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId));
  const connection = useConnection(connectionId);
  const pop = useMobileNavStore((s) => s.pop);
  const drawerOpen = useUIStore((s) => s.terminalKeysDrawerOpen);
  const keys = useDesktopKeys(sessionId);
  const hwKeyboard = useHardwareKeyboard();
  const { keyboardVisible, bottomInset } = useVisualViewport();
  useLeaveWhenSessionGone(sessionId, !session);

  return (
    <div
      data-mobile-desktop={sessionId}
      className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)"
      style={{ paddingBottom: keyboardVisible ? bottomInset : hwKeyboard ? "var(--vt-safe-bottom)" : undefined }}
    >
      <MobileScreenHeader
        title={connection ? connectionDisplayName(connection) : session?.connectionName ?? ""}
        subtitle={connection && `${protocolLabel(connection)} · ${hostAndPort(connection)}`}
        onBack={pop}
      />
      <div className="relative flex-1 min-h-0">
        {session && <SessionConnectionOverlay session={session} banner />}
        <RemoteDesktopPane mobile sessionId={sessionId} visible={active} active={active} />
      </div>
      {!hwKeyboard && drawerOpen && <MobileKeysDrawer keyboardOpen={keyboardVisible} target={keys} />}
      {!hwKeyboard && <MobileExtraKeysRow keyboardOpen={keyboardVisible} target={keys} />}
    </div>
  );
}
