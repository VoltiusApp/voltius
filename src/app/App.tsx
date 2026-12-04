import { useEffect, useState } from "react";
import { startSshLinks } from "@/services/hostLinks";
import DesktopShell from "@/components/layout/DesktopShell";
import { lazyNamed } from "@/utils/lazyNamed";
import { isMobilePlatform, usePlatform } from "@/utils/platform";
import SplashScreen from "@/components/layout/SplashScreen";
import AppLockOverlay from "@/components/layout/AppLockOverlay";
import SettingsModal from "@/components/settings/SettingsModal";
import { ImportExportModal } from "@/components/import-export/ImportExportModal";
import { SnippetVariableModal } from "@/components/terminal/SnippetVariableModal";
import { PendingSequenceModal } from "@/components/terminal/PendingSequenceModal";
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
import ThemeCreator from "@/components/theme-creator/ThemeCreator";
import { PromoHost } from "@/components/promos/PromoHost";
import CloudAuthModal from "@/components/layout/CloudAuthModal";
import EnrollModal from "@/components/enrollment/EnrollModal";
import WhatsNewModal from "@/components/changelog/WhatsNewModal";
import { EmailVerificationRequiredModal } from "@/components/notifications/EmailVerificationRequiredModal";
import { SyncedPluginConsentHost } from "@/components/settings/SyncedPluginConsentHost";
import { DeepLinkConfirmModal } from "@/components/terminal/DeepLinkConfirmModal";
import { FileAccessRequestModal } from "@/components/shared/FileAccessRequestModal";
import { DatabaseDiscoveryDialog } from "@/components/database/discovery/DatabaseDiscoveryDialog";
import { TransactionCloseConfirm } from "@/components/database/TransactionCloseConfirm";
import { LanSyncIntroModal } from "@/components/shared/LanSyncIntroModal";
import { PairDeviceDialog } from "@/components/shared/PairDeviceDialog";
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
  useEffect(() => watchSessionConnections(), []);
  const globalPendingInject = useSnippetStore((s) => s.globalPendingInject);
  const setGlobalPendingInject = useSnippetStore((s) => s.setGlobalPendingInject);

  if (!ready) {
    return <SplashScreen onReady={() => setReady(true)} />;
  }

  if (platform === null) return null;
  const isMobileShell = isMobilePlatform(platform);

  return (
    <div className="chrome-frame h-full w-full flex flex-col overflow-hidden animate-fadeIn">
      {isMobileShell ? <MobileShell /> : <DesktopShell />}
      <SettingsModal />
      <ImportExportModal />

      <NotificationToastContainer />
      {!isMobileShell && <FileAccessRequestModal />}
      <ThemeCreator />
      <PromoHost />
      <CloudAuthModal />
      <EnrollModal />
      <WhatsNewModal />
      <EmailVerificationRequiredModal />
      <DeepLinkConfirmModal />
      <SyncedPluginConsentHost />
      <LanSyncIntroModal />
      <PairDeviceDialog />
      <DatabaseDiscoveryDialog />
      <TransactionCloseConfirm />
      <RuleSetPromptHost />
      <VaultIdentityDialogHost />
      <GlobalTransferQueue />

      {/* Global snippet variable modal — triggered from OmniSearch, the
          snippets page and the mobile snippet list */}
      {globalPendingInject && (
        <SnippetVariableModal
          snippetName={globalPendingInject.snippet.name}
          partialTemplate={globalPendingInject.partialTemplate}
          userVars={globalPendingInject.userVars}
          initialValues={globalPendingInject.initialValues}
          onInject={(resolvedText, execute) => {
            void injectPendingSnippet(globalPendingInject, resolvedText, execute);
            setGlobalPendingInject(null);
          }}
          onClose={() => setGlobalPendingInject(null)}
        />
      )}

      {/* Global snippet sequence variable modal */}
      <PendingSequenceModal />
      <AppLockOverlay />
    </div>
  );
}

export default App;
