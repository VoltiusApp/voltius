import { lazy, memo, Suspense, useCallback, useEffect, useState } from "react";
import { useAppLockStore } from "@/stores/appLockStore";
import { usePreviewActive } from "@/hooks/previewScope";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "@/stores/sessionStore";
import { sessionClosed } from "@/stores/reconnectBackoff";
import { useUIStore } from "@/stores/uiStore";
import { useVaultStore } from "@/stores/vaultStore";
import { useBlockedTeamVault } from "@/hooks/useBlockedTeamVault";
import TeamVaultStatePanel from "@/components/team/TeamVaultStatePanel";
import { MultiplayerSessionView } from "@/components/terminal/MultiplayerSessionView";
import { HostAwareTerminalView, SessionConnectionOverlay } from "@/components/terminal/SessionView";
import HomePage from "@/components/home/HomePage";
import HostsPage from "@/components/hosts/HostsPage";
import KeychainPage from "@/components/keychain/KeychainPage";
import KnownHostsPage from "@/components/known-hosts/KnownHostsPage";
import PlaceholderPage from "@/components/placeholder/PlaceholderPage";
import SFTPPage from "@/components/filetransfer/SFTPPage";
import { SnippetsPage } from "@/components/snippets/SnippetsPage";
import { PortForwardingPage } from "@/components/port_forwarding/PortForwardingPage";
import MembersPage from "@/components/members/MembersPage";
import AuditLogsPage from "@/components/logs/AuditLogsPage";
import { Icon } from "@iconify/react";
import { useHostPingPolling } from "@/hooks/useHostPingPolling";
import { EmptySplitPane } from "@/components/panes/PaneTerminal";
import { WebPane } from "@/components/panes/WebPane";
import { PaneView } from "@/components/panes/PaneView";
import { usePaneDragController } from "@/components/panes/usePaneDragController";
import { DropZones } from "@/components/panes/DropZones";
import { DragGhost } from "@/components/panes/DragGhost";
import { getPaneSessionIds, useLayoutStore } from "@/stores/layoutStore";
import { isStatusBarVisible } from "@/utils/sessionVisibility";
import type { TerminalSession } from "@/types";

const DatabasePage = lazy(() => import("@/components/database/DatabasePage"));

function NoVaultSelected() {
  const { t } = useTranslation();
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-4 bg-(--t-bg-base)">
      <div
        className="flex items-center justify-center rounded-3xl w-[5.333rem] h-[5.333rem] text-(--t-text-dim)"
        style={{
          background: "linear-gradient(135deg, var(--t-bg-elevated) 0%, var(--t-bg-card) 100%)",
          border: "1px solid var(--t-border)",
        }}
      >
        <Icon icon="lucide:vault" width={36} />
      </div>
      <div className="flex flex-col items-center gap-1.5 text-center">
        <span className="text-base font-semibold text-(--t-text-primary)">
          {t("layout.mainPanel.noVaultSelectedTitle")}
        </span>
        <span className="text-sm text-(--t-text-dim) max-w-[18.667rem]">
          {t("layout.mainPanel.noVaultSelectedBody")}
        </span>
      </div>
    </div>
  );
}

const PLACEHOLDER_PAGES: Record<string, { icon: string; title: string; description: string }> = {};

const SessionTab = memo(function SessionTab({
  session,
  selected,
  showSplitWorkspace,
  covered,
  sftpPanelOpen,
}: {
  session: TerminalSession;
  selected: boolean;
  showSplitWorkspace: boolean;
  covered: boolean;
  sftpPanelOpen: boolean;
}) {
  // Hidden under a vault page, or it refits to the vault layout and back.
  const visible = !showSplitWorkspace && selected && !covered;
  const shown = selected && !covered && !sftpPanelOpen;
  const onClosed = useCallback(
    (remoteExit: boolean) => sessionClosed(session.type, session.id, remoteExit),
    [session.type, session.id],
  );
  return (
    <div className={`absolute inset-0 ${visible ? "z-10" : "z-0 invisible"}`}>
      <SessionConnectionOverlay session={session} />
      {session.type === "multiplayer" ? (
        <MultiplayerSessionView localSessionId={session.id} active={shown} visible={visible} />
      ) : session.type === "web" ? (
        <WebPane session={session} visible={visible && !covered && !sftpPanelOpen} />
      ) : (
        <HostAwareTerminalView
          session={session}
          active={shown && session.status === "connected"}
          visible={visible}
          statusBarVisible={isStatusBarVisible({
            sessionId: session.id,
            activeSessionId: selected ? session.id : null,
            showSplitWorkspace,
            overlayContent: covered,
            sftpPanelOpen,
          })}
          onClosed={onClosed}
        />
      )}
      {selected && !covered && <DropZones target={{ type: "session", sessionId: session.id }} />}
    </div>
  );
});

export default function MainPanel() {
  const sessions = useSessionStore((s) => s.sessions);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const homeView = useUIStore((s) => s.homeView);
  const activeNav = useUIStore((s) => s.activeNav);
  const locked = useAppLockStore(s => s.kind !== null);
  const previewing = usePreviewActive() !== null;
  const [visitedDatabase, setVisitedDatabase] = useState(false);
  const sftpPanelOpen = useUIStore((s) => s.sftpPanelOpen);
  const databaseVisible = activeNav === "databases" && !homeView && !sftpPanelOpen;
  useEffect(() => { if (databaseVisible) setVisitedDatabase(true); }, [databaseVisible]);
  const selectedVaultIds = useVaultStore((s) => s.selectedVaultIds);
  const splitRoot = useLayoutStore((s) => s.root);
  const splitTabs = useLayoutStore((s) => s.splitTabs);
  const splitTabActive = useLayoutStore((s) => s.splitTabActive);
  const splitSessionIds = splitTabs.flatMap((tab) => getPaneSessionIds(tab.root));

  usePaneDragController();

  const noVaultSelected = selectedVaultIds.length === 0;
  useHostPingPolling();

  // Check if selected vault is a team vault in a non-loaded state
  const blockedTeamVault = useBlockedTeamVault();
  const showTeamVaultState = blockedTeamVault !== null && !homeView;
  const showSplitWorkspace = activeNav === "terminal" && splitTabActive && !sftpPanelOpen;

  // Determine vault/home overlay to show on top of terminals
  let overlayContent: React.ReactNode = null;
  if (homeView && activeNav !== "terminal") {
    overlayContent = <HomePage />;
  } else if (activeNav === "hosts") {
    overlayContent = <HostsPage />;
  } else if (activeNav === "keychain") {
    overlayContent = <KeychainPage />;
  } else if (activeNav === "snippets") {
    overlayContent = <SnippetsPage />;
  } else if (activeNav === "known-hosts") {
    overlayContent = <KnownHostsPage />;
  } else if (activeNav === "port-forwarding") {
    overlayContent = <PortForwardingPage />;
  } else if (activeNav === "members") {
    overlayContent = <MembersPage />;
  } else if (activeNav === "logs") {
    overlayContent = <AuditLogsPage />;
  } else {
    const placeholder = PLACEHOLDER_PAGES[activeNav];
    if (placeholder) {
      overlayContent = <PlaceholderPage {...placeholder} />;
    }
  }

  return (
    <main className="flex-1 relative overflow-hidden bg-(--t-bg-terminal)">
      {noVaultSelected ? (
        <div className="absolute inset-0 flex flex-col overflow-hidden">
          <NoVaultSelected />
        </div>
      ) : showTeamVaultState ? (
        <div className="absolute inset-0 flex flex-col overflow-hidden">
          <TeamVaultStatePanel status={blockedTeamVault!.status} teamId={blockedTeamVault!.teamId} />
        </div>
      ) : sessions.length === 0 && !showSplitWorkspace ? (
        <div className="absolute inset-0 flex flex-col overflow-hidden">
          {overlayContent ?? <HostsPage />}
        </div>
      ) : (
        <>
          <div className="absolute inset-0 flex overflow-hidden">
            <div className="flex-1 relative">
              {splitRoot && (
                <div className={`absolute inset-0 flex overflow-hidden${showSplitWorkspace ? "" : " invisible pointer-events-none"}`}>
                  <PaneView node={splitRoot} visible={showSplitWorkspace} />
                </div>
              )}
              {showSplitWorkspace && !splitRoot && (
                <div className="absolute inset-0 flex overflow-hidden">
                  <EmptySplitPane />
                </div>
              )}
              {sessions
                .filter((session) => !splitSessionIds.includes(session.id))
                .map((session) => (
                  <SessionTab
                    key={session.id}
                    session={session}
                    selected={session.id === activeSessionId}
                    showSplitWorkspace={showSplitWorkspace}
                    covered={!!overlayContent || databaseVisible}
                    sftpPanelOpen={sftpPanelOpen}
                  />
                ))}
            </div>
          </div>
          {overlayContent && (
            <div className="absolute inset-0 z-20 flex flex-col overflow-hidden">
              {overlayContent}
            </div>
          )}
        </>
      )}
      <div
        className="absolute inset-0 z-30 flex flex-col overflow-hidden"
        style={{ display: sftpPanelOpen ? "flex" : "none" }}
      >
        <SFTPPage />
      </div>
      <DragGhost />
      {(visitedDatabase || databaseVisible) && !locked && !previewing && !noVaultSelected && !blockedTeamVault && <div
        className="absolute inset-0 z-20" style={{display: databaseVisible ? "block" : "none"}}>
        <Suspense fallback={null}><DatabasePage key={JSON.stringify(selectedVaultIds)} vault={JSON.stringify(selectedVaultIds)} /></Suspense>
      </div>}
    </main>
  );
}
