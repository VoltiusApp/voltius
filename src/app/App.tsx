import { WorkspaceOverlay } from "@/components/shared/WindowPortal";
import { WorkspaceDialogs } from "@/components/layout/WorkspaceDialogs";
import { useEffect, useState } from "react";
import { startSshLinks } from "@/services/hostLinks";
import DesktopShell from "@/components/layout/DesktopShell";
import { lazyNamed } from "@/utils/lazyNamed";
import { isMobilePlatform, usePlatform } from "@/utils/platform";
import SplashScreen from "@/components/layout/SplashScreen";
import AppLockOverlay from "@/components/layout/AppLockOverlay";
import { SnippetVariableModal } from "@/components/terminal/SnippetVariableModal";
import { PendingSequenceModal } from "@/components/terminal/PendingSequenceModal";
import { SnippetRunDialog } from "@/components/snippets/SnippetRunDialog";
import { nativeWindowOf } from "@/services/focusWorkspaceWindow";
import { bindWindowDragRegions } from "@/services/windowDragRegion";
import { useKeyboard } from "@/hooks/useKeyboard";
import { useInputUndo } from "@/hooks/useInputUndo";
import { useSessionExpiration } from "@/hooks/useSessionExpiration";
import { useApplyTheme } from "@/hooks/useApplyTheme";
import { useThemeAutomation } from "@/hooks/useThemeAutomation";
import { useApplyUiScale } from "@/hooks/useApplyUiScale";
import { useCoreOmniCommands } from "@/hooks/useCoreOmniCommands";
import { useImportExportContributions } from "@/hooks/useImportExportContributions";
import { useConnectionPresenceBroadcast } from "@/hooks/useConnectionPresenceBroadcast";
import { useMcpServerSync } from "@/hooks/useMcpServerSync";
import { useChangelogAutoOpen } from "@/hooks/useChangelogAutoOpen";
import { useLaunchPromo } from "@/hooks/useLaunchPromo";
import { useSnippetStore } from "@/stores/snippetStore";
import { injectPendingSnippet } from "@/services/snippetPendingInject";
import { initUpdaterListener } from "@/services/updater";
import { useUpdaterPrefStore } from "@/stores/updaterPrefStore";
import { restoreWorkspaceOnLaunch } from "@/stores/workspaceRestore";
import { startLiveSessionPublisher } from "@/services/liveSessionPublisher";
import { startCrossDeviceSessions } from "@/services/crossDeviceSessions";
import { startNetworkWatch } from "@/stores/reconnectBackoff";
import { startIdentityPickRefresh } from "@/services/teamDataManager";
import { startTeamInbox } from "@/services/teamInbox";
import { startTeamVaultNames } from "@/services/teamVaultNames";
import { startTeamDataScrub } from "@/services/teamDataScrub";
import { startDeepLinks } from "@/services/deepLink";
import { NotificationToastContainer } from "@/components/notifications/NotificationToastContainer";
import { PromoHost } from "@/components/promos/PromoHost";
import { EmailVerificationRequiredModal } from "@/components/notifications/EmailVerificationRequiredModal";
import { SyncedPluginConsentHost } from "@/components/settings/SyncedPluginConsentHost";
import { DeepLinkConfirmModal } from "@/components/terminal/DeepLinkConfirmModal";
import { FileAccessRequestModal } from "@/components/shared/FileAccessRequestModal";
import { DatabaseDiscoveryDialog } from "@/components/database/discovery/DatabaseDiscoveryDialog";
import { TransactionCloseConfirm } from "@/components/database/TransactionCloseConfirm";
import { UnsavedEditsCloseConfirm } from "@/components/panes/UnsavedEditsCloseConfirm";
import { LanSyncIntroModal } from "@/components/shared/LanSyncIntroModal";
import { ApproveDeviceHost } from "@/components/shared/ApproveDeviceDialog";
import { RecoveryKeyPromptHost } from "@/components/shared/RecoveryKeyPrompt";
import { PairDeviceDialog } from "@/components/shared/PairDeviceDialog";
import { VaultHistoryDialog } from "@/components/vaultHistory/VaultHistoryDialog";
import { RecentlyDeletedDialog } from "@/components/recentlyDeleted/RecentlyDeletedDialog";
import { useDeepLinkStore } from "@/stores/deepLinkStore";
import { GlobalTransferQueue } from "@/components/filetransfer/GlobalTransferQueue";
import { RuleSetPromptHost } from "@/components/permissions/RuleSetPromptHost";
import { VaultIdentityDialogHost } from "@/components/connections/VaultIdentityDialog";
import { setRuleSetMoveConfirmer } from "@/services/teamObjectPersistence";
import { confirmRuleSetMove } from "@/services/ruleSetMoveGuard";
import { holdQuitWhileTransactionsOpen, holdsTransactions } from "@/services/closeSession";
import { setDatabaseCloseGuard } from "@/stores/mobileNavStore";
import { watchSessionConnections } from "@/stores/databaseStore";
import { startSshConfigOnboarding } from "@/services/sshConfig/onboarding";

const MobileShell = lazyNamed(() => import("@/components/mobile/MobileShell"), "default");

setRuleSetMoveConfirmer(confirmRuleSetMove);
setDatabaseCloseGuard(holdsTransactions);

function App() {
  const [ready, setReady] = useState(false);
  useKeyboard();
  useInputUndo();
  useSessionExpiration(ready);
  useApplyTheme();
  useThemeAutomation();
  useApplyUiScale();
  useCoreOmniCommands();
  useImportExportContributions();
  useConnectionPresenceBroadcast();
  useMcpServerSync();
  useChangelogAutoOpen();
  useLaunchPromo(ready);
  useEffect(() => { initUpdaterListener(); useUpdaterPrefStore.getState().load(); }, []);
  useEffect(() => startTeamInbox(), []);
  useEffect(() => startTeamVaultNames(), []);
  useEffect(() => startTeamDataScrub(), []);
  useEffect(() => startDeepLinks(), []);
  useEffect(() => startSshLinks(), []);
  useEffect(() => startNetworkWatch(), []);
  useEffect(() => startIdentityPickRefresh(), []);
  useEffect(() => {
    if (ready) {
      useDeepLinkStore.getState().setReady(true);
      void restoreWorkspaceOnLaunch().then(() => {
        startLiveSessionPublisher();
        startCrossDeviceSessions();
      });
    }
  }, [ready]);
  useEffect(() => (ready ? startSshConfigOnboarding() : undefined), [ready]);
  const platform = usePlatform();
  useEffect(() => (platform && !isMobilePlatform(platform) ? holdQuitWhileTransactionsOpen() : undefined), [platform]);
  // Tauri's own drag script always zooms on a double click, whatever System Settings says.
  useEffect(() => (platform === "macos" ? bindWindowDragRegions(document, () => nativeWindowOf()) : undefined), [platform]);
  useEffect(() => watchSessionConnections(), []);
  const globalPendingInject = useSnippetStore((s) => s.globalPendingInject);
  const setGlobalPendingInject = useSnippetStore((s) => s.setGlobalPendingInject);

  if (!ready) {
    return <><SplashScreen onReady={() => setReady(true)} /><RecoveryKeyPromptHost /></>;
  }

  if (platform === null) return null;
  const isMobileShell = isMobilePlatform(platform);

  return (
    <div className="chrome-frame h-full w-full flex flex-col overflow-hidden animate-fadeIn">
      {isMobileShell ? <MobileShell /> : <DesktopShell />}

      <WorkspaceDialogs />
      <NotificationToastContainer />
      {!isMobileShell && <FileAccessRequestModal />}
      <PromoHost />
      <EmailVerificationRequiredModal />
      <DeepLinkConfirmModal />
      <SyncedPluginConsentHost />
      <LanSyncIntroModal />
      <PairDeviceDialog />
      <ApproveDeviceHost />
      <RecoveryKeyPromptHost />
      <VaultHistoryDialog />
      <RecentlyDeletedDialog />
      <DatabaseDiscoveryDialog />
      <TransactionCloseConfirm />
      <UnsavedEditsCloseConfirm />
      <RuleSetPromptHost />
      <VaultIdentityDialogHost />
      <GlobalTransferQueue />

      {/* Global snippet variable modal — triggered from OmniSearch, the
          snippets page and the mobile snippet list */}
      {globalPendingInject && (
        <WorkspaceOverlay windowId={globalPendingInject.windowId}>
          <SnippetVariableModal
            snippetName={globalPendingInject.snippet.name}
            partialTemplate={globalPendingInject.partialTemplate}
            userVars={globalPendingInject.userVars}
            initialValues={globalPendingInject.initialValues}
            onInject={(values, execute) => {
              void injectPendingSnippet(globalPendingInject, values, execute);
              setGlobalPendingInject(null);
            }}
            onClose={() => setGlobalPendingInject(null)}
          />
        </WorkspaceOverlay>
      )}

      {/* Global snippet sequence variable modal */}
      <PendingSequenceModal />
      <SnippetRunDialog />
      <AppLockOverlay />
    </div>
  );
}

export default App;
