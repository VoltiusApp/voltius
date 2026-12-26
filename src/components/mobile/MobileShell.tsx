import { useEffect } from "react";
import { PreviewContentScope } from "@/hooks/previewScope";
import BottomTabBar from "./BottomTabBar";
import VaultSwitcherSheet from "./sheets/VaultSwitcherSheet";
import SyncSheet from "./sheets/SyncSheet";
import MobileViewAsSheets from "./viewAs/MobileViewAsSheets";
import NotificationsSheet from "./sheets/NotificationsSheet";
import MobileHostsScreen from "./screens/MobileHostsScreen";
import MobileHostEditScreen from "./screens/MobileHostEditScreen";
import MobileSnippetsScreen from "./screens/MobileSnippetsScreen";
import MobileSnippetEditScreen from "./screens/MobileSnippetEditScreen";
import MobileMoreScreen from "./screens/MobileMoreScreen";
import HostActionsSheet from "./sheets/HostActionsSheet";
import MobileSessionLayer from "./MobileSessionLayer";
import MobileTerminalScreen from "./screens/MobileTerminalScreen";
import MobileExtraKeysRow from "./MobileExtraKeysRow";
import MobileKeysDrawer from "./MobileKeysDrawer";
import { DrawerToggle } from "./mobileKeys";
import MobileKeychainScreen from "./screens/MobileKeychainScreen";
import MobileKeyEditScreen from "./screens/MobileKeyEditScreen";
import MobileIdentityEditScreen from "./screens/MobileIdentityEditScreen";
import MobilePortForwardingScreen from "./screens/MobilePortForwardingScreen";
import MobileKnownHostsScreen from "./screens/MobileKnownHostsScreen";
import MobileLogsScreen from "./screens/MobileLogsScreen";
import MobileSftpScreen from "./panels/MobileSftpScreen";
import MobileTerminalPanelScreen from "./panels/MobileTerminalPanelScreen";
import { PendingConflictDialog } from "@/components/filetransfer/ConflictDialog";
import MobileAccountPage from "./screens/MobileAccountPage";
import MobileVaultSettingsScreen from "./screens/MobileVaultSettingsScreen";
import MobileViewAsBar from "./viewAs/MobileViewAsBar";
import MobileViewAsAreas from "./viewAs/MobileViewAsAreas";
import MobileViewAsDraftBar from "./viewAs/MobileViewAsDraftBar";
import { TeamSessions } from "@/components/hosts/TeamSessions";
import MobilePanelHeader from "./panels/MobilePanelHeader";
import MobileMembersScreen from "./screens/MobileMembersScreen";
import MobileMemberScreen from "./screens/MobileMemberScreen";
import MobileHeader from "./MobileHeader";
import TeamVaultStatePanel from "@/components/team/TeamVaultStatePanel";
import MobileSnippetTargetSheet from "./sheets/MobileSnippetTargetSheet";
import MobileSnippetActionsSheet from "./sheets/MobileSnippetActionsSheet";
import MobilePasswordsSheet from "./sheets/MobilePasswordsSheet";
import MobileSnippetsSheet from "./sheets/MobileSnippetsSheet";
import type { MobileScreen } from "@/stores/mobileNavCore";
import { useTranslation } from "react-i18next";


import { useVaultStore } from "@/stores/vaultStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useMobileSessionCount } from "./useMobileSessions";
import { DatabasePane } from "@/components/panes/DatabasePane";
import { MobileDesktopScreen } from "@/components/mobile/screens/MobileDesktopScreen";
import { useUIStore } from "@/stores/uiStore";
import { usePreviewStore } from "@/stores/previewStore";
import { usePluginStore } from "@/stores/pluginStore";
import { resolvePanelScreen } from "./mobilePanelDispatch";
import { useAndroidBack } from "@/hooks/useAndroidBack";
import { useBackPeekStore } from "@/hooks/predictiveBack";
import { pickLayers, stackLayers, stackRootVisible, useFadeThrough, useLayerTransition } from "@/hooks/pageTransition";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { useHostPingPolling } from "@/hooks/useHostPingPolling";
import { usePfToastBridge } from "@/hooks/usePfToastBridge";
import { useLiveDetectPolicy } from "@/hooks/useLiveDetectPolicy";
import { openPortForwardingPage } from "@/services/portForwardingNav";
import { useBlockedTeamVault } from "@/hooks/useBlockedTeamVault";
import { refitSession } from "@/hooks/useTerminal";
import { installRipples } from "@/lib/ripple";
import { useLauncherShortcuts } from "./useLauncherShortcuts";
import { useSingleVaultSelection } from "./useSingleVaultSelection";
import { useHardwareKeyboard, useIsAndroid } from "@/utils/platform";

export default function MobileShell() {
  const { t } = useTranslation();
  const selectedVaultIds = useVaultStore((s) => s.selectedVaultIds);
  const isAndroid = useIsAndroid();
  useAndroidBack();
  useHostPingPolling(); // desktop mounts this in MainPanel; the mobile shell doesn't
  // Touch feedback on every row / button / key, delegated from the document (Android only).
  useEffect(() => (document.documentElement.hasAttribute("data-android") ? installRipples() : undefined), []);
  usePfToastBridge(openPortForwardingPage);
  useLiveDetectPolicy();
  useLauncherShortcuts();
  useSingleVaultSelection();
  const navTab = useMobileNavStore((s) => s.tab);
  const stack = useMobileNavStore((s) => s.stack);
  const sheet = useMobileNavStore((s) => s.sheet);
  const top = stack[stack.length - 1];
  // A predictive-back preview of the top page reveals what's under it (previous page or tab screen).
  const peek = useBackPeekStore((s) => s.peek === "stack") && stack.length > 0;
  // Push / pop transition: the covered or leaving page stays mounted while it animates.
  const transition = useLayerTransition(stack, stack.length, (t) =>
    pickLayers(
      t.dir,
      (role) => document.querySelector(`[data-mobile-stack-page="${role}"]`)?.firstElementChild as HTMLElement | null,
      () => document.querySelector<HTMLElement>("[data-mobile-tab-screen]"),
    ));
  const pages = stackLayers(stack, transition, peek);
  // The tab screen (and terminal / SFTP) under the stack: shown at root and while a page over it moves.
  const tabScreen = stackRootVisible(stack.length, transition, peek);
  // Tab switch at the root = M3 fade-through of the content area. `tab` (what is rendered)
  // lags the store's tab by the fade-out; the tab bar follows the store at once. A switch
  // that also clears a pushed page (setTab from a page) swaps at once under the page's pop.
  const tab = useFadeThrough(navTab, stack.length === 0 && !transition,
    () => document.querySelector<HTMLElement>("[data-mobile-tab-content]"));
  const hasSessions = useMobileSessionCount() > 0;
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const keysDrawerOpen = useUIStore((s) => s.terminalKeysDrawerOpen);
  const hwKeyboard = useHardwareKeyboard();
  const notificationsOpen = useUIStore((s) => s.notificationCenterOpen);
  const mobileScreens = usePluginStore((s) => s.mobileScreens);
  const pop = useMobileNavStore((s) => s.pop);
  const draftDocked = usePreviewStore((s) => s.draft !== null && s.side?.kind !== "access");

  // Plugin-contributed mobile screens pushed by kind (docker-logs…), looked
  // up by kind so uninstalling/disabling a plugin removes its screen — mirrors
  // registerRightPanelSection on desktop. Renders nothing if no plugin owns `kind`.
  const renderMobileScreen = (kind: string, props: Record<string, unknown>) => {
    const screen = [...mobileScreens.values()].find((s) => s.kind === kind);
    if (!screen) return null;
    const Render = screen.render;
    return <Render {...props} sessionId={props.sessionId as string} onBack={pop} />;
  };

  // A team vault that cannot show its contents replaces the vault's screens with
  // the explanatory panel, the way MainPanel does on desktop (issue #70).
  const blockedTeamVault = useBlockedTeamVault();

  // Terminal tab with sessions = immersive: hide the tab bar, give xterm every pixel.
  // Never while the blocked panel is up — it covers the screens, so dropping the tab
  // bar as well would leave the member no way off the vault at all.
  const immersive = tab === "terminal" && hasSessions && !top && !blockedTeamVault;
  const tabBarVisible = !immersive && !top;
  const terminalVisible = tab === "terminal" && tabScreen;
  // SFTP tab is always-mounted (below) so its connections/cwd survive tab switches; this only gates visibility.
  const sftpVisible = !terminalVisible && tab === "sftp" && tabScreen;

  // Keyboard-aware layout: pin the whole shell to the visual-viewport height while a
  // terminal session is foreground, so the soft keyboard shrinks the app (the extra-keys
  // row lands flush above it) instead of the WebView growing behind the keyboard. This
  // must sit on the OUTER container — a flex-1 inner child would grow past the keyboard
  // regardless of an explicit height. usableHeight is 0 until first measured.
  // Not on Android: SystemInsets.kt already resizes the WebView, and a pin that lags it by a
  // React render refits xterm after the frame started, which blanks the WebGL canvas for a frame.
  const { usableHeight, keyboardVisible } = useVisualViewport();
  const shellHeight = immersive && !isAndroid && usableHeight > 0 ? usableHeight : undefined;
  useEffect(() => {
    if (terminalVisible && activeSessionId) {
      const id = requestAnimationFrame(() => refitSession(activeSessionId));
      return () => cancelAnimationFrame(id);
    }
    // usableHeight (== visual viewport height) captures every keyboard inset change.
  }, [usableHeight, terminalVisible, activeSessionId]);

  // One pushed page. Rendered per stack layer: the top one, plus the one under it or the
  // leaving one during a push / pop transition or a predictive-back peek.
  const renderPage = (screen: MobileScreen) => {
    const panel = resolvePanelScreen(screen);
    return (
      <>
        {screen.kind === "host-edit" && <MobileHostEditScreen hostId={screen.hostId} placement={screen.placement} />}
        {screen.kind === "snippet-edit" && <MobileSnippetEditScreen snippetId={screen.snippetId} placement={screen.placement} draft={screen.draft} />}
        {screen.kind === "key-edit" && <MobileKeyEditScreen keyId={screen.keyId} mode={screen.mode} />}
        {screen.kind === "identity-edit" && <MobileIdentityEditScreen identityId={screen.identityId} />}
        {screen.kind === "more-page" && screen.page === "keychain" && <MobileKeychainScreen />}
        {screen.kind === "more-page" && screen.page === "port-forwarding" && <MobilePortForwardingScreen />}
        {screen.kind === "more-page" && screen.page === "known-hosts" && <MobileKnownHostsScreen />}
        {screen.kind === "more-page" && screen.page === "logs" && <MobileLogsScreen />}
        {screen.kind === "more-page" && screen.page === "sessions" && (
          <div className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)">
            <MobilePanelHeader title={t("mobile.viewAs.areas.sessions")} />
            <div data-vt-hit-scope className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-3 break-words"><TeamSessions /></div>
          </div>
        )}
        {screen.kind === "more-page" && screen.page === "members" && <MobileMembersScreen vaultId={selectedVaultIds[0] ?? null} />}
        {screen.kind === "member" && <MobileMemberScreen teamId={screen.teamId} userId={screen.userId} />}
        {panel && renderMobileScreen(panel.screenKind, panel.props)}
        {screen.kind === "panel-sftp" && <MobileSftpScreen presetConnectionId={screen.connectionId} />}
        {screen.kind === "database" && <DatabasePane mobile sessionId={screen.sessionId} connectionId={screen.connectionId} />}
        {screen.kind === "desktop" && <MobileDesktopScreen sessionId={screen.sessionId} connectionId={screen.connectionId} active={screen === top} />}
        {screen.kind === "panel" && <MobileTerminalPanelScreen section={screen.section} sessionId={screen.sessionId} />}
        {screen.kind === "account" && <MobileAccountPage />}
        {screen.kind === "vault-settings" && <MobileVaultSettingsScreen vaultId={screen.vaultId} page={screen.page} />}
      </>
    );
  };

  return (
    <div
      className="relative h-full w-full flex flex-col overflow-hidden bg-(--t-bg-base)"
      data-mobile-shell
      style={{
        paddingTop: "var(--vt-safe-top)", paddingLeft: "var(--vt-safe-left)", paddingRight: "var(--vt-safe-right)",
        height: shellHeight,
      }}
    >
      <MobileViewAsBar />
      <PreviewContentScope><MobileViewAsAreas /></PreviewContentScope>
      <div
        className="flex-1 relative flex flex-col"
        style={{ overflow: "clip" }}
        data-mobile-tab-content
      >
        <PreviewContentScope>
          {/* Terminal chrome: chips row (sessions) or empty-state — only when terminal tab is foreground */}
          {terminalVisible && <MobileTerminalScreen />}
          <div className="flex-1 relative" style={{ overflow: "clip", overscrollBehavior: "contain" }}>
            {/* Always-mounted sessions; visibility toggled so xterm survives tab switches */}
            <MobileSessionLayer visible={terminalVisible && hasSessions} />
            {terminalVisible && hasSessions && hwKeyboard && (
              <DrawerToggle keyboardOpen={keyboardVisible} className="absolute right-3 bottom-3 z-30 w-11 h-11 rounded-full flex items-center justify-center"
                style={{ boxShadow: "var(--t-elev-2)" }} />
            )}
            {/* Non-terminal tab content layers above the session layer when terminal isn't foreground */}
            {/* Not while the vault is blocked: these screens list vault objects, and the
                panel covers them anyway. The session and SFTP layers below stay mounted —
                unmounting them would drop a live terminal or an SFTP connection. */}
            {!terminalVisible && tab !== "sftp" && !blockedTeamVault && (
              <div className="absolute inset-0 flex flex-col bg-(--t-bg-base)" style={{ overflow: "clip" }} data-mobile-tab-screen>
                {tab === "hosts" && tabScreen && <MobileHostsScreen />}
                {tab === "snippets" && tabScreen && <MobileSnippetsScreen />}
                {tab === "more" && tabScreen && <MobileMoreScreen />}
              </div>
            )}
            {/* Always-mounted SFTP tab; visibility toggled so connections + cwd survive tab switches.
                MobileSftpScreen's own root is absolute inset-0 z-30 — it stacks above the overlay above. */}
            <div className={sftpVisible ? "contents" : "invisible pointer-events-none"}>
              <MobileSftpScreen asTab visible={sftpVisible} />
            </div>
            <PendingConflictDialog />
          </div>
          {/* Extra-keys row: always present while the terminal is foreground with a session — usable
              even when the keyboard is closed (keys write to the PTY without needing input focus).
              When the keyboard opens, the shell shrinks to usableHeight so the row sits above it. */}
          {terminalVisible && hasSessions && keysDrawerOpen && <MobileKeysDrawer keyboardOpen={keyboardVisible} />}
          {terminalVisible && hasSessions && (hwKeyboard
            ? <div className="shrink-0" style={{ height: "var(--vt-safe-bottom)", background: "var(--t-bg-chrome)" }} />
            : <MobileExtraKeysRow keyboardOpen={keyboardVisible} />)}
          {/* Pushed full-screen pages overlay everything. Each layer's wrapper is layout-neutral
              (display: contents); transitions and predictive back animate its first child. */}
          {pages.map(({ item, index, role }) => (
            <div key={`${index}:${item.kind}`} className="contents" data-mobile-stack-page={role}>
              {renderPage(item)}
            </div>
          ))}
          {/* Above every screen and pushed page — all of them read vault objects this
              member cannot see yet. MobileHeader rides along because it owns the vault
              switcher: desktop leaves its sidebar uncovered, and this is the mobile
              equivalent of that escape route. */}
          {blockedTeamVault && (
            <div className="absolute inset-0 z-40 flex flex-col bg-(--t-bg-base)">
              <MobileHeader />
              <TeamVaultStatePanel status={blockedTeamVault.status} teamId={blockedTeamVault.teamId} />
            </div>
          )}
        </PreviewContentScope>
      </div>
      {draftDocked && <MobileViewAsDraftBar safeBottom={!tabBarVisible && !keyboardVisible} />}
      {/* Hide the tab bar while a full-screen page is pushed — it would otherwise sit
          visible-but-covered under the overlay, and tapping a tab silently clears the stack.
          It slides away / back rather than vanishing (useSlideAway). */}
      <BottomTabBar visible={tabBarVisible} />
      {sheet?.kind === "vault-switcher" && <VaultSwitcherSheet />}
      {sheet?.kind === "sync" && <SyncSheet />}
      {sheet?.kind === "passwords" && <MobilePasswordsSheet sessionId={sheet.sessionId} />}
      <MobileViewAsSheets />
      <PreviewContentScope>
        {sheet?.kind === "host-actions" && <HostActionsSheet hostId={sheet.hostId} fromEditor={sheet.fromEditor} />}
        {sheet?.kind === "snippet-target" && (
          <MobileSnippetTargetSheet snippetId={sheet.snippetId} mode={sheet.mode} preselectSessionId={sheet.preselectSessionId} />
        )}
        {sheet?.kind === "snippet-actions" && <MobileSnippetActionsSheet snippetId={sheet.snippetId} />}
        {sheet?.kind === "snippets" && <MobileSnippetsSheet sessionId={sheet.sessionId} />}
      </PreviewContentScope>
      {/* The bells only toggle this; one sheet, whichever tab (or deep link) opened it. */}
      {notificationsOpen && <NotificationsSheet />}
    </div>
  );
}
