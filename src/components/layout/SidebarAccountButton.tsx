import { Icon } from "@iconify/react";
import { useState, useEffect, useRef } from "react";
import { createWindowPortal } from "@/components/shared/WindowPortal";
import { useTranslation } from "react-i18next";
import { useUIStore } from "@/stores/uiStore";
import { useThemeStore } from "@/stores/themeStore";
import { useRipple } from "@/hooks/useRipple";
import { useAnchoredPopover } from "@/hooks/useAnchoredPopover";
import { getAccountMode, getMyHandle } from "@/services/account";
import { lockApp } from "@/services/appLock";
import { serverAllowed } from "@/services/policy/serverPolicy";
import { getSwitchTargets, saveCurrentAccount, switchToAccount, removeSavedAccount, type ActiveAccount, type SavedAccount } from "@/services/savedAccounts";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { useSignOutConfirm } from "@/hooks/useSignOutConfirm";
import { DropdownMenuItem } from "@/components/shared/DropdownMenuItem";
import { useCopyHandle } from "@/hooks/useCopyHandle";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { useSecurityStore } from "@/stores/securityStore";
import { useEffectiveLockSettings } from "@/hooks/useEffectiveLockSettings";
import { canLockApp } from "@/utils/accountMode";
import { instanceLabel } from "@/utils/serverInstance";
import { IMMEDIATELY, sessionTimeoutLabel, sessionTimeoutValue } from "@/utils/sessionTimeout";
import { accountErrorText } from "@/services/accountErrors";

/**
 * An account on the official cloud keeps the plain user icon; a self-hosted one
 * is drawn as what it is, so two accounts sharing an email still read apart.
 */
const accountIcon = (instance: string | null) => (instance ? "lucide:server" : "lucide:circle-user");

export function SidebarAccountButton() {
  const { t } = useTranslation();
  const { createRipple, rippleEls } = useRipple();
  const openCloudAuth = useUIStore((s) => s.openCloudAuth);
  const uiScale = useUIStore((s) => s.uiScale);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const popover = useAnchoredPopover(open, () => setOpen(false), buttonRef);
  const [pos, setPos] = useState({ bottom: 0, left: 0 });
  const [accountMode, setAccountMode] = useState<string | null>(null);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [switchTargets, setSwitchTargets] = useState<SavedAccount[]>([]);
  const [accountHandle, setAccountHandle] = useState<string | null>(null);
  const [accountServerUrl, setAccountServerUrl] = useState<string | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<SavedAccount | null>(null);
  const [pendingRemove, setPendingRemove] = useState<SavedAccount | null>(null);
  const { requestSignOut, signOutConfirm } = useSignOutConfirm();
  const { copied: handleCopied, copy: copyHandle } = useCopyHandle(accountHandle);
  const { sessionTimeoutMinutes } = useEffectiveLockSettings();
  const systemAuthUnlock = useSecurityStore((s) => s.systemAuthUnlock);

  const refreshAccountInfo = async (): Promise<ActiveAccount> => {
    const { invoke: inv } = await import("@/lib/invoke");
    const [mode, email, accountId, serverUrl] = await Promise.all([
      getAccountMode().catch(() => null),
      inv<string | null>("keychain_get", { key: "email" }).catch(() => null),
      inv<string | null>("keychain_get", { key: "account_id" }).catch(() => null),
      inv<string | null>("keychain_get", { key: "server_url" }).catch(() => null),
    ]);
    setAccountMode(mode);
    setAccountEmail(email);
    setAccountServerUrl(serverUrl);
    void getMyHandle().then((handle) => setAccountHandle(handle || null)).catch(() => {});
    return { account_id: accountId, email, server_url: serverUrl };
  };

  useEffect(() => { refreshAccountInfo(); }, []);

  const openDropdown = async () => {
    // Close without waiting on the keychain — the refresh below only matters
    // when the menu is about to be shown.
    if (open) { setOpen(false); return; }
    if (buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      setPos({ bottom: window.innerHeight - rect.bottom, left: rect.right + 8 });
    }
    const [active] = await Promise.all([
      refreshAccountInfo(),
      // A keychain that refuses this write is exactly how an account goes
      // missing from the switcher, so it is said out loud rather than swallowed.
      saveCurrentAccount().catch((e) => reportAccountError("saveFailed", e)),
    ]);
    const targets = await getSwitchTargets(active).catch(() => [] as SavedAccount[]);
    setSwitchTargets(targets);
    setOpen(true);
  };

  const reportAccountError = (key: "switchFailed" | "saveFailed", e: unknown) => {
    useNotificationStore.getState().addToast({
      source: APP_SOURCE,
      type: "toast",
      message: t(`layout.sidebarAccount.${key}`, { error: accountErrorText(e, t) }),
      severity: "error",
      duration: 8000,
    });
  };

  const handleLockVault = async () => {
    setOpen(false);
    await lockApp();
  };

  const handleDisconnect = () => {
    setOpen(false);
    requestSignOut();
  };

  const handleSwitchAccount = async (account: SavedAccount) => {
    setOpen(false);
    try {
      await switchToAccount(account);
    } catch (e) {
      // The switch tears the session down before it rebuilds it; a silent
      // rejection would leave the user staring at an unchanged window.
      reportAccountError("switchFailed", e);
    }
  };

  /**
   * Leaving a local account destroys it: it is not in the switcher, so the
   * switch discards its data instead of parking it. Ask first.
   */
  const requestSwitch = (account: SavedAccount) => {
    setOpen(false);
    if (accountMode === "server") { void handleSwitchAccount(account); return; }
    setPendingSwitch(account);
  };

  const canLock = canLockApp(accountMode, systemAuthUnlock);
  const autoLockSublabel =
    sessionTimeoutMinutes === null ? t("layout.sidebarAccount.autoLockOff")
    : sessionTimeoutMinutes === IMMEDIATELY ? t("layout.sidebarAccount.autoLockImmediately")
    : t("layout.sidebarAccount.autoLockAfter", { duration: sessionTimeoutLabel(t, sessionTimeoutValue(sessionTimeoutMinutes)) });

  const currentInstance = accountMode === "server" ? instanceLabel(accountServerUrl) : null;

  const requestRemove = (e: React.MouseEvent, account: SavedAccount) => {
    e.stopPropagation();
    setOpen(false);
    setPendingRemove(account);
  };

  const handleRemoveSavedAccount = async (account_id: string) => {
    setPendingRemove(null);
    await removeSavedAccount(account_id);
    setSwitchTargets((prev) => prev.filter((a) => a.account_id !== account_id));
  };

  return (
    <>
      <button
        ref={buttonRef}
        onClick={() => void openDropdown()}
        onPointerDown={createRipple}
        title={t("layout.sidebarAccount.accountTitle")}
        className="flex items-center justify-center relative overflow-hidden transition-all shrink-0"
        style={{
          width: 44,
          height: 44,
          borderRadius: open ? "0.75rem" : "1.375rem",
          background: open ? "var(--t-bg-elevated)" : "transparent",
          color: open ? "var(--t-text-bright)" : "var(--t-text-dim)",
          transition: "border-radius 200ms, background 200ms, color 200ms",
        }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLButtonElement).style.borderRadius = "0.75rem";
          (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-elevated)";
          (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-bright)";
        }}
        onMouseLeave={(e) => {
          if (!open) {
            (e.currentTarget as HTMLButtonElement).style.borderRadius = "1.375rem";
            (e.currentTarget as HTMLButtonElement).style.background = "transparent";
            (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-dim)";
          }
        }}
      >
        {rippleEls}
        <Icon icon="lucide:circle-user" width={18} />
      </button>

      {popover.mounted && createWindowPortal(
        <div
          ref={popover.panelRef}
          className="fixed z-9999"
          style={{
            bottom: pos.bottom,
            left: pos.left,
            transform: `scale(${uiScale})`,
            transformOrigin: "bottom left",
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className={`surface-float p-1.5 flex flex-col min-w-56 ${popover.className}`} style={popover.style}>
            {(accountEmail || accountMode) && (
              <>
                <div className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Icon icon={accountIcon(currentInstance)} width={16} style={{ color: "var(--t-text-dim)" }} />
                    <span className="text-sm font-medium truncate" style={{ color: "var(--t-text-primary)" }}>
                      {accountEmail ?? t("layout.sidebarAccount.localAccountFallback")}
                    </span>
                  </div>
                  {accountHandle && (
                    <button
                      type="button"
                      onClick={copyHandle}
                      title={t("layout.sidebarAccount.copyHandle")}
                      className="flex items-center gap-1 mt-0.5 text-xs transition-colors"
                      style={{ color: "var(--t-text-dim)" }}
                    >
                      <span className="truncate">@{accountHandle}</span>
                      <Icon icon={handleCopied ? "lucide:check" : "lucide:copy"} width={11} />
                    </button>
                  )}
                  {accountMode && (
                    <span className="text-xs mt-0.5 block truncate" style={{ color: "var(--t-text-dim)" }} title={currentInstance ? accountServerUrl ?? undefined : undefined}>
                      {currentInstance ?? (accountMode === "server" ? t("layout.sidebarAccount.modeCloud") : accountMode === "local" ? t("layout.sidebarAccount.modeLocalPassword") : t("layout.sidebarAccount.modeLocal"))}
                    </span>
                  )}
                </div>
                <div className="h-px bg-(--t-bg-input) -mx-1.5 my-0.5" />
              </>
            )}

            {canLock && (
              <DropdownMenuItem
                icon="lucide:lock"
                label={t("layout.sidebarAccount.lockVault")}
                sublabel={autoLockSublabel}
                onClick={() => void handleLockVault()}
              />
            )}

            {canLock && (
              <DropdownMenuItem
                icon="lucide:timer"
                label={t("layout.sidebarAccount.autoLock")}
                onClick={() => { setOpen(false); useUIStore.getState().openSettings("account"); }}
              />
            )}

            <DropdownMenuItem
              icon="lucide:bug"
              label={t("layout.sidebarAccount.reportBug")}
              onClick={() => { setOpen(false); useUIStore.getState().openSettings("diagnostics"); }}
            />

            <DropdownMenuItem
              icon="lucide:palette"
              label={t("layout.sidebarAccount.appearance")}
              onClick={() => { setOpen(false); useUIStore.getState().openSettings("appearance"); }}
            />
            <DropdownMenuItem
              icon="lucide:sun-moon"
              label={t("layout.sidebarAccount.toggleTheme")}
              onClick={() => { setOpen(false); useThemeStore.getState().toggleLightDark(); }}
            />

            {accountMode !== "server" && (
              <DropdownMenuItem
                icon="lucide:log-in"
                label={t("layout.sidebarAccount.signInSignUp")}
                onClick={() => { openCloudAuth("signin"); setOpen(false); }}
              />
            )}

            {accountMode === "server" && (
              <DropdownMenuItem
                icon="lucide:user-plus"
                label={t("layout.sidebarAccount.addAccount")}
                onClick={() => { openCloudAuth("signin", "add"); setOpen(false); }}
              />
            )}

            {accountMode === "server" && (
              <DropdownMenuItem icon="lucide:log-out" label={t("common.action.disconnect")} onClick={handleDisconnect} />
            )}

            {switchTargets.length > 0 && (
              <>
                <div className="h-px bg-(--t-bg-input) -mx-1.5 my-0.5" />
                <div className="px-3 pt-2 pb-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: "var(--t-text-dim)" }}>
                    {t("layout.sidebarAccount.switchAccount")}
                  </span>
                </div>
                {switchTargets.map((account) => {
                  const instance = instanceLabel(account.server_url);
                  const blocked = !serverAllowed(account.server_url);
                  return (
                    <DropdownMenuItem
                      key={account.account_id}
                      icon={accountIcon(instance)}
                      iconSize={16}
                      label={account.email ?? t("layout.sidebarAccount.localAccountFallback")}
                      sublabel={blocked ? t("common.policy.managed") : instance ?? (account.mode === "server" ? t("layout.sidebarAccount.savedAccountCloud") : t("layout.sidebarAccount.savedAccountLocal"))}
                      title={instance ? account.server_url ?? undefined : undefined}
                      disabled={blocked}
                      onClick={() => requestSwitch(account)}
                      trailing={
                        <button
                          type="button"
                          title={t("layout.sidebarAccount.removeSavedAccount")}
                          className="opacity-0 group-hover:opacity-100 p-0.5 rounded-sm transition-opacity text-(--t-text-dim) hover:text-(--t-status-error)"
                          onClick={(e) => requestRemove(e, account)}
                        >
                          <Icon icon="lucide:x" width={12} />
                        </button>
                      }
                    />
                  );
                })}
              </>
            )}
          </div>
        </div>,
        document.body,
      )}

      {pendingSwitch && (
        <ConfirmModal
          title={t("layout.sidebarAccount.leaveLocalTitle")}
          message={t("layout.sidebarAccount.leaveLocalMessage", {
            account: pendingSwitch.email ?? t("layout.sidebarAccount.localAccountFallback"),
          })}
          confirmLabel={t("layout.sidebarAccount.leaveLocalConfirm")}
          onConfirm={() => { const account = pendingSwitch; setPendingSwitch(null); void handleSwitchAccount(account); }}
          onCancel={() => setPendingSwitch(null)}
        />
      )}

      {pendingRemove && (
        <ConfirmModal
          title={t("layout.sidebarAccount.removeTitle")}
          message={t("layout.sidebarAccount.removeMessage", {
            account: pendingRemove.email ?? t("layout.sidebarAccount.localAccountFallback"),
          })}
          confirmLabel={t("layout.sidebarAccount.removeConfirm")}
          onConfirm={() => void handleRemoveSavedAccount(pendingRemove.account_id)}
          onCancel={() => setPendingRemove(null)}
        />
      )}

      {signOutConfirm}
    </>
  );
}
