import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConnectionHeader } from "./ConnectionHeader";
import { ConnectionErrorPanel, ReconnectBanner, ReconnectWaitPanel } from "./ConnectionStatusPanel";
import { ConnectionSteps } from "./ConnectionSteps";
import { NetbirdSetupPanel } from "./NetbirdSetupPanel";
import { HostKeyConflictPanel } from "./HostKeyConflictPanel";
import { IdentityUnavailablePanel } from "./IdentityUnavailablePanel";
import { PassphrasePromptPanel } from "./PassphrasePromptPanel";
import { BrowserCheckPanel } from "./BrowserCheckPanel";
import { AuthPromptPanel } from "./AuthPromptPanel";
import { UsernamePromptPanel } from "./UsernamePromptPanel";
import { VaultErrorPanel } from "./VaultErrorPanel";
import { useConnectionSteps, useHostKeyConflict } from "./hooks";
import { useDismissBlockedReason } from "@/hooks/useSessionLocked";
import { DismissBlockedContext } from "./dismissBlocked";
import type { ConnectionOverlayProps } from "./types";
import { activateStep, isMissingUsernameError, isNoAuthError, isPassphraseError } from "./utils";
import { isVaultErrorCode } from "@/services/vaultErrors";

export default function ConnectionOverlay({
  sessionId,
  status,
  errorMessage,
  errorCode,
  name,
  subtitle,
  icon,
  vaultId,
  connectionId,
  steps: stepConfigs,
  stepEventName,
  conflictEventName,
  tailscaleAuth,
  autoOpenCheck,
  netbirdChallenge,
  netbird,
  onNetbirdLogin,
  className,
  onDismiss,
  onRetry,
  reconnectWait,
  onRetryNow,
  onRetryWithPassphrase,
  onRetryWithAuth,
  identityPick,
  onUseHostCredential,
  onEnableLegacyAlgorithms,
  proxyCommandPrompt,
  variant,
}: ConnectionOverlayProps) {
  const dismissBlocked = useDismissBlockedReason(sessionId);
  const { t } = useTranslation();
  const { steps, visible } = useConnectionSteps({ status, errorCode, stepConfigs, stepEventName });
  const { conflict, resolving, resolveConflict } = useHostKeyConflict({
    sessionId,
    status,
    conflictEventName,
  });

  const [choosing, setChoosing] = useState(false);
  useEffect(() => setChoosing(false), [identityPick]);

  if (!visible) return null;

  const isError = status === "error";
  const isConnecting = status === "connecting";
  // Outranks the message-based prompts: the credentials are stored, just unreadable.
  const vaultCode = isError && isVaultErrorCode(errorCode) ? errorCode : null;
  const pickIsHere = !!identityPick && identityPick.connectionId === connectionId;
  const showIdentityPick = isError && !!identityPick && !choosing;
  const showChooser = isError && pickIsHere && choosing && !!onRetryWithAuth;
  const showVaultError = !identityPick && !!vaultCode;
  const prompting = isError && !identityPick && !vaultCode;
  const showPassphrasePrompt = prompting && isPassphraseError(errorMessage) && !!onRetryWithPassphrase;
  const showUsernamePrompt = prompting && isMissingUsernameError(errorMessage) && !!onRetryWithAuth;
  const showAuthPrompt = prompting && isNoAuthError(errorMessage) && !!onRetryWithAuth;
  // An error the user can fix in one click: the retry button does that first.
  const fix = !isError ? undefined
    : errorCode === "ssh-legacy-algorithms-required" && onEnableLegacyAlgorithms
      ? { label: t("terminal.overlay.connectionError.enableLegacyAndRetry"), run: onEnableLegacyAlgorithms }
      : errorCode === "proxy-command-not-trusted" && proxyCommandPrompt
        ? { label: t("terminal.overlay.connectionError.allowProxyCommandAndRetry"), run: proxyCommandPrompt.allow }
        : undefined;
  const proxyCommandShown = !!proxyCommandPrompt && fix?.run === proxyCommandPrompt.allow;
  const checking = isConnecting && (netbirdChallenge || tailscaleAuth);
  const verify = tailscaleAuth?.state === "verify" ? tailscaleAuth : undefined;
  const checkUrl = netbirdChallenge?.verificationUri ?? verify?.url;
  const authDetail = tailscaleAuth?.state === "authenticating"
    ? "Tailscale SSH"
    : steps.find((step) => step.id === "authenticating")?.detail;
  const progressSteps = checking
    ? activateStep(steps, stepConfigs, "authenticating", authDetail)
    : steps;
  const setupNetbird = isError && errorCode === "ssh-netbird-sso-required" && onNetbirdLogin;
  const showSpecialPanel =
    setupNetbird || checking || (conflict && !isError) || showIdentityPick || showChooser || showVaultError || showPassphrasePrompt || showUsernamePrompt || showAuthPrompt;

  if (variant === "banner" && isConnecting && !showSpecialPanel) {
    return (
      <DismissBlockedContext.Provider value={dismissBlocked}>
        <ReconnectBanner wait={reconnectWait} onRetryNow={onRetryNow} onDismiss={onDismiss} />
      </DismissBlockedContext.Provider>
    );
  }

  return (
    <DismissBlockedContext.Provider value={dismissBlocked}>
      <div className={className ?? "absolute inset-0 z-20 flex items-center justify-center bg-(--t-bg-terminal)"}>
        <div className={`flex flex-col items-center gap-6 w-80 max-w-full text-center ${checking ? "max-h-full overflow-y-auto px-2 py-3" : ""}`}>
          <ConnectionHeader
            icon={icon}
            name={name}
            subtitle={subtitle}
            isConnecting={isConnecting}
            showSpecialPanel={!!showSpecialPanel}
          />

          {conflict && !isError ? (
            <HostKeyConflictPanel conflict={conflict} resolving={resolving} onResolve={(action) => void resolveConflict(action)} />
          ) : setupNetbird ? (
            <NetbirdSetupPanel key={connectionId ?? sessionId} initial={netbird} onSubmit={setupNetbird} onCancel={onDismiss} />
          ) : showIdentityPick ? (
            <IdentityUnavailablePanel
              issue={identityPick}
              onChoose={pickIsHere ? () => setChoosing(true) : undefined}
              onUseHost={pickIsHere ? onUseHostCredential : undefined}
              onCancel={onDismiss}
            />
          ) : showChooser ? (
            <AuthPromptPanel
              vaultId={vaultId}
              connectionId={connectionId}
              hostName={name}
              initialMode="identity"
              repairVia={identityPick.via}
              onSubmit={(override, save) => onRetryWithAuth?.(override, save)}
              onCancel={onDismiss}
            />
          ) : showVaultError && vaultCode ? (
            <VaultErrorPanel code={vaultCode} onRetry={onRetry} onCancel={onDismiss} />
          ) : showPassphrasePrompt ? (
            <PassphrasePromptPanel
              onSubmit={onRetryWithPassphrase}
              onCancel={onDismiss}
            />
          ) : showUsernamePrompt ? (
            <UsernamePromptPanel
              vaultId={vaultId}
              connectionId={connectionId}
              hostName={name}
              onSubmit={(override, save) => onRetryWithAuth?.(override, save)}
              onCancel={onDismiss}
            />
          ) : showAuthPrompt ? (
            <AuthPromptPanel
              vaultId={vaultId}
              connectionId={connectionId}
              hostName={name}
              onSubmit={(override, save) => onRetryWithAuth?.(override, save)}
              onCancel={onDismiss}
            />
          ) : (
            <>
              <ConnectionSteps steps={progressSteps} authPrompt={checking && (
                <BrowserCheckPanel
                  key={checkUrl}
                  kind={netbirdChallenge ? "netbird" : "tailscaleCheck"}
                  url={checkUrl}
                  banner={netbirdChallenge ? undefined : verify?.banner}
                  autoOpen={autoOpenCheck && !netbirdChallenge && verify?.autoOpen}
                  code={netbirdChallenge?.userCode}
                  onCancel={onDismiss}
                />
              )} />

              {isConnecting && !checking && reconnectWait && (
                <ReconnectWaitPanel wait={reconnectWait} onRetryNow={onRetryNow} onDismiss={onDismiss} />
              )}

              {isError && (
                <ConnectionErrorPanel
                  // The refused command gets its own block below, not a place in the sentence.
                  errorMessage={proxyCommandShown ? t("errors.proxy-command-not-trusted", { command: "" }).trim() : errorMessage}
                  detail={proxyCommandShown && (
                    <code data-testid="refused-proxy-command" className="block mt-2 px-2 py-1.5 rounded text-left text-xs font-mono break-all whitespace-pre-wrap text-(--t-text-primary) bg-(--t-bg-card)">
                      {proxyCommandPrompt?.command}
                    </code>
                  )}
                  retryLabel={fix?.label}
                  onRetry={fix?.run ?? onRetry}
                  onDismiss={onDismiss}
                />
              )}
            </>
          )}
        </div>
      </div>
    </DismissBlockedContext.Provider>
  );
}
