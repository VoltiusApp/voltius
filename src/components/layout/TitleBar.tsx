import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useUIStore } from "@/stores/uiStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useThemeStore } from "@/stores/themeStore";
import { syncStatusTooltip } from "@/services/syncStatusText";
import type { EffectiveSync } from "@/services/syncProviders";
import { usePlanDisplay } from "@/services/planDisplay";
import { startTrialOrCheckout } from "@/services/promos";
import { useSyncProviders } from "@/hooks/useSyncProviders";
import { useRipple } from "@/hooks/useRipple";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { holdsControl } from "@/utils/multiplayerControl";
import { ShareMenu } from "@/components/terminal/ShareMenu";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { SyncDropdown } from "@/components/layout/SyncDropdown";
import { usePluginInstaller } from "@/components/settings/usePluginInstaller";
import { useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { useWindowSessions } from "@/stores/terminalWindowStore";
import { useAllConnections } from "@/hooks/useAllConnections";
import { TrafficLightGap, WindowControls } from "./WindowControls";
import { useTitleBarChrome } from "@/hooks/useTitleBarChrome";
import { useStatusBarContributions } from "@/hooks/useStatusBarContributions";
import { StatusDot } from "@/components/shared/StatusDot";
import { GREYED_CLASS } from "@/components/shared/greyed";
import { EffectiveSyncIcon, effectiveSyncColor, useSyncMotion } from "@/components/shared/SyncStatusIcon";
import { sessionLabel } from "@/utils/sessionLabel";
import { useToggle } from "@/stores/toggleSettingsStore";
import { toggleHostTree, useHostTreeStore } from "@/stores/hostTreeStore";
import { SFTP_TAB_ICON } from "@/lib/conceptIcons";
import { isTerminalSession } from "@/utils/sessionType";
import { TabStrip } from "@/components/layout/TabStrip";

export default function TitleBar() {
  const scope = useWorkspaceWindow();
  const chrome = useTitleBarChrome(scope);
  const { t } = useTranslation();
  const setActiveNav = useUIStore((s) => s.setActiveNav);
  const leaveTerminal = useUIStore((s) => s.leaveTerminal);
  const activeNav = useUIStore((s) => s.activeNav);
  const rightPanelOpen = useUIStore((s) => s.rightPanelOpen);
  const setRightPanelOpen = useUIStore((s) => s.setRightPanelOpen);
  const toggleRightPanel = useUIStore((s) => s.toggleRightPanel);
  const sftpPanelOpen = useUIStore((s) => s.sftpPanelOpen);
  const setSftpPanelOpen = useUIStore((s) => s.setSftpPanelOpen);
  const [sideTabs] = useToggle("side-tabs");
  const [hostTree] = useToggle("host-tree");
  const hostTreeOpen = useHostTreeStore((s) => s.open);
  const activeThemeName = useThemeStore((s) => s.getActiveTheme().name);
  const { sessions: allSessions, activeSessionId } = useSessionStore();
  const sessions = useWindowSessions(allSessions);
  const connections = useAllConnections();
  const titleBarItems = useStatusBarContributions("titlebar.right");

  const { providers: syncProviders, effective: sync } = useSyncProviders();
  const syncInstaller = usePluginInstaller();

  const accountMode = useSubscriptionStore((s) => s.accountMode);

  const [syncDropdownOpen, setSyncDropdownOpen] = useState(false);
  const syncButtonRef = useRef<HTMLButtonElement>(null);

  const showTerminal = activeSessionId !== null && sessions.length > 0 && activeNav === "terminal" && !sftpPanelOpen;
  const isVaultsActive = !sftpPanelOpen && activeNav !== "terminal";
  const isVaultCompact = !isVaultsActive && sessions.length > 0;

  const mpConnections = useTeamSessionStore((s) => s.connections);
  const [shareDropdownOpen, setShareDropdownOpen] = useState(false);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const tier = useSubscriptionStore((s) => s.tier);
  const openSettings = useUIStore((s) => s.openSettings);
  const openCloudAuth = useUIStore((s) => s.openCloudAuth);

  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isActiveSessionMultiplayer = activeSession?.type === "multiplayer";
  const shareUnsupported = !!activeSession && !isTerminalSession(activeSession);
  const activeMp = activeSessionId ? mpConnections[activeSessionId] : undefined;
  const isActiveSessionSharing = !!activeMp && !activeMp.ended;
  const isActiveSessionEnded = !!activeMp?.ended;

  const isSftpCompact = !sftpPanelOpen && sessions.length > 0;

  useEffect(() => {
    if (sessions.length === 0) leaveTerminal();
  }, [sessions.length, activeNav, leaveTerminal]);

  return (
    <div
      data-tauri-drag-region="deep"
      className={`flex items-center ${chrome.height} shrink-0 select-none bg-transparent`}
    >
      {chrome.trafficLights && <TrafficLightGap />}
      {/* Tabs row */}
      <div
        className="flex items-center flex-1 h-full gap-1.5 px-1 min-w-0"
      >
        {/* Vaults button */}
        <button
          onClick={() => {
            setSftpPanelOpen(false);
            setActiveNav("hosts");
          }}
          className="flex items-center gap-2.5 h-9 shrink-0 transition-all"
          style={{
            marginLeft: "0.75rem",
            background: isVaultsActive ? "var(--t-vault-tab-active-bg)" : "var(--t-vault-tab-bg)",
            color: isVaultsActive ? "var(--t-text-primary)" : "var(--t-text-secondary)",
            borderRadius: "0.667rem",
            padding: isVaultCompact ? "0 0.667rem" : "0 1.067rem",
          }}
          onMouseEnter={(e) => {
            if (!isVaultsActive) (e.currentTarget as HTMLButtonElement).style.background = "var(--t-vault-tab-active-bg)";
          }}
          onMouseLeave={(e) => {
            if (!isVaultsActive) {
              (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-secondary)";
              (e.currentTarget as HTMLButtonElement).style.background = "var(--t-vault-tab-bg)";
            }
          }}
        >
          <Icon icon="lucide:vault" width={20} />
          {!isVaultCompact && <span>{t("common.entity.vaults")}</span>}
        </button>

        {/* SFTP button */}
        <button
          onClick={() => {
            const nextOpen = !sftpPanelOpen;
            if (nextOpen) setRightPanelOpen(false);
            setSftpPanelOpen(nextOpen);
          }}
          className="flex items-center gap-2.5 h-9 shrink-0 transition-all"
          style={{
            background: sftpPanelOpen ? "var(--t-vault-tab-active-bg)" : "var(--t-vault-tab-bg)",
            color: sftpPanelOpen ? "var(--t-text-primary)" : "var(--t-text-secondary)",
            borderRadius: "0.667rem",
            padding: isSftpCompact ? "0 0.667rem" : "0 1.067rem",
          }}
          title={t("layout.titleBar.sftpTitle")}
          onMouseEnter={(e) => {
            if (!sftpPanelOpen) {
              (e.currentTarget as HTMLButtonElement).style.background = "var(--t-vault-tab-active-bg)";
            }
          }}
          onMouseLeave={(e) => {
            if (!sftpPanelOpen) {
              (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-secondary)";
              (e.currentTarget as HTMLButtonElement).style.background = "var(--t-vault-tab-bg)";
            }
          }}
        >
          <Icon icon={SFTP_TAB_ICON} width={20} />
          {!isSftpCompact && <span>{t("layout.titleBar.sftp")}</span>}
        </button>

        {hostTree && showTerminal && (
          <PanelToggle icon="lucide:panel-left" title={t(hostTreeOpen ? "layout.hostTree.hide" : "layout.hostTree.show")} open={hostTreeOpen} onClick={toggleHostTree} />
        )}

        {/* Separator */}
        {sessions.length > 0 && !sideTabs && (
          <div className="shrink-0 w-px h-[1.667rem] bg-(--t-bg-card-hover)" />
        )}

        {sideTabs ? <div className="flex-1 min-w-0" /> : <TabStrip orientation="horizontal" />}
      </div>

      {accountMode === "server" && <SubscriptionBadge />}

      {/* Sync indicator */}
      <SyncIndicator
        anchorRef={syncButtonRef}
        sync={sync}
        active={syncDropdownOpen}
        onClick={() => setSyncDropdownOpen((o) => !o)}
      />
      <SyncDropdown
        anchorRef={syncButtonRef}
        open={syncDropdownOpen}
        onClose={() => setSyncDropdownOpen(false)}
        providers={syncProviders}
        installer={syncInstaller}
      />
      {syncInstaller.modal}

      {/* Watching / Ended badge — guest in a multiplayer session */}
      {showTerminal && isActiveSessionMultiplayer && (
        <div className="flex items-center px-1 shrink-0">
          {isActiveSessionEnded ? (
            <span
              className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium"
              style={{
                background: "color-mix(in srgb, var(--t-status-error) 12%, transparent)",
                color: "var(--t-status-error)",
                border: "1px solid color-mix(in srgb, var(--t-status-error) 25%, transparent)",
              }}
            >
              <StatusDot tone="error" size="sm" />
              {t("layout.titleBar.ended")}
            </span>
          ) : (
            <span
              className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium"
              style={{
                background: "color-mix(in srgb, var(--t-accent) 12%, transparent)",
                color: "var(--t-accent)",
                border: "1px solid color-mix(in srgb, var(--t-accent) 25%, transparent)",
              }}
            >
              <StatusDot tone="accent" size="sm" motion="pulse" />
              {activeMp && holdsControl(activeMp) ? t("terminal.multiplayerBar.youHaveControl") : t("layout.titleBar.watching")}
            </span>
          )}
        </div>
      )}

      {/* Share button — only in terminal view for non-multiplayer sessions */}
      {showTerminal && !isActiveSessionMultiplayer && (
        <div className="flex items-center px-1 shrink-0">
          <button
            ref={shareButtonRef}
            onClick={() => setShareDropdownOpen((o) => !o)}
            disabled={shareUnsupported}
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs transition-all ${GREYED_CLASS}`}
            style={{
              background: isActiveSessionSharing
                ? "color-mix(in srgb, var(--t-accent) 15%, transparent)"
                : shareDropdownOpen ? "var(--t-bg-elevated)" : "transparent",
              color: isActiveSessionSharing ? "var(--t-accent)" : "var(--t-text-secondary)",
              border: isActiveSessionSharing
                ? "1px solid color-mix(in srgb, var(--t-accent) 30%, transparent)"
                : "1px solid transparent",
            }}
            title={
              shareUnsupported              ? t("database.session.shareUnavailable") :
              isActiveSessionSharing        ? t("layout.titleBar.sharingCurrently") :
              accountMode !== "server"      ? t("layout.titleBar.signInToShare") :
              tier === "free"               ? t("layout.titleBar.sharingRequiresPro") :
                                              t("layout.titleBar.shareTerminal")
            }
            onMouseEnter={(e) => {
              if (!shareUnsupported && !isActiveSessionSharing && !shareDropdownOpen) {
                (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-primary)";
                (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-elevated)";
              }
            }}
            onMouseLeave={(e) => {
              if (!isActiveSessionSharing && !shareDropdownOpen) {
                (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-secondary)";
                (e.currentTarget as HTMLButtonElement).style.background = "transparent";
              }
            }}
          >
            <Icon icon="lucide:radio" width={13} />
            {isActiveSessionSharing ? t("layout.titleBar.sharing") : t("layout.titleBar.share")}
          </button>
          {activeSessionId && (
            <ShareMenu
              anchorRef={shareButtonRef}
              open={shareDropdownOpen && !shareUnsupported}
              onClose={() => setShareDropdownOpen(false)}
              activeSessionId={activeSessionId}
              connectionName={activeSession ? sessionLabel(activeSession) : t("layout.titleBar.terminalFallback")}
              connectionVaultId={connections.find((c) => c.id === activeSession?.connectionId)?.vault_id}
              isLoggedIn={accountMode === "server"}
              tier={tier}
              onSignIn={() => { setShareDropdownOpen(false); openCloudAuth("signin"); }}
              onUpgrade={() => { setShareDropdownOpen(false); openSettings("account"); }}
            />
          )}
        </div>
      )}

      {/* Right panel toggle — only in terminal view */}
      {showTerminal && (
        <div className="flex items-center px-2 shrink-0">
          <PanelToggle icon="lucide:panel-right" title={t("layout.titleBar.themesTools", { theme: activeThemeName })} open={rightPanelOpen} onClick={() => toggleRightPanel()} />
        </div>
      )}

      {titleBarItems.map(({ key, node }) => (
        <span key={key} data-tauri-drag-region="false" className="flex items-center shrink-0">{node}</span>
      ))}

      <NotificationBell />

      <WindowControls scope={scope} />
    </div>
  );
}


export function SubscriptionBadge() {
  const openSettings = useUIStore((s) => s.openSettings);
  const plan = usePlanDisplay();
  const [hovered, setHovered] = useState(false);

  return (
    <div className="flex items-center px-1 shrink-0">
      <button
        onClick={() => (plan.trialOffer ? void startTrialOrCheckout("pro", "titlebar") : openSettings("account"))}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className="flex items-center gap-1.5 h-7 rounded-lg overflow-hidden transition-all"
        style={{
          maxWidth: hovered ? "10rem" : "2rem",
          padding: hovered ? "0 0.5rem" : "0 0.375rem",
          whiteSpace: "nowrap",
          transition: "max-width 250ms ease, padding 250ms ease, color 150ms ease",
          color: plan.trialEndingSoon
            ? "var(--t-status-warning)"
            : hovered
              ? plan.premium ? "#f59e0b" : "var(--t-accent)"
              : plan.premium ? "#f59e0b" : "var(--t-text-secondary)",
          background: hovered ? "var(--t-bg-elevated)" : "transparent",
        }}
        title={plan.viaTooltip ?? plan.badge}
      >
        <Icon
          icon={plan.icon}
          width={14}
          className="shrink-0"
        />
        <span className="text-xs font-medium overflow-hidden" style={{ opacity: hovered ? 1 : 0, transition: "opacity 150ms ease" }}>
          {plan.badge}
        </span>
      </button>
    </div>
  );
}

function SyncIndicator({ anchorRef, sync, active, onClick }: {
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  sync: EffectiveSync;
  active: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const { createRipple, rippleEls } = useRipple();
  const motion = useSyncMotion(sync.status);
  const status = motion.status;
  const color = effectiveSyncColor(sync, motion);
  const title = syncStatusTooltip(t, sync, status);

  return (
    <div className="flex items-center px-1 shrink-0">
      <button
        ref={anchorRef}
        onClick={onClick}
        onPointerDown={createRipple}
        className="flex items-center justify-center w-8 h-8 rounded-xl transition-colors relative overflow-hidden cursor-pointer"
        style={{
          color: active ? "var(--t-tab-active-text)" : color,
          background: active ? "var(--t-tab-active-bg)" : "transparent",
          border: active ? "1px solid var(--t-tab-active-border)" : "1px solid transparent",
        }}
        title={title}
        onMouseEnter={(e) => {
          if (!active) {
            (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-toolbar)";
            (e.currentTarget as HTMLButtonElement).style.color = status === "error"
              ? "var(--t-status-error)" : "var(--t-tab-active-text)";
          }
        }}
        onMouseLeave={(e) => {
          if (!active) {
            (e.currentTarget as HTMLButtonElement).style.background = "transparent";
            (e.currentTarget as HTMLButtonElement).style.color = color;
          }
        }}
      >
        {rippleEls}
        <EffectiveSyncIcon sync={sync} motion={motion} width={18} />
      </button>
    </div>
  );
}

function PanelToggle({ icon, title, open, onClick }: { icon: string; title: string; open: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="p-1.5 rounded-md shrink-0 transition-all"
      style={{
        background: open ? "var(--t-tab-active-bg)" : "transparent",
        color: open ? "var(--t-tab-active-text)" : "var(--t-text-secondary)",
        border: open ? "1px solid var(--t-tab-active-border)" : "1px solid transparent",
      }}
      title={title}
      onMouseEnter={(e) => { if (!open) { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-bright)"; (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-elevated)"; } }}
      onMouseLeave={(e) => { if (!open) { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-secondary)"; (e.currentTarget as HTMLButtonElement).style.background = "transparent"; } }}
    >
      <Icon icon={icon} width={16} />
    </button>
  );
}
