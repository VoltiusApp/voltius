import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConnectionHeader } from "./ConnectionHeader";
import { ConnectionErrorPanel, DisconnectedPanel, ReconnectBanner, ReconnectWaitPanel } from "./ConnectionStatusPanel";
import { ConnectionSteps } from "./ConnectionSteps";
import { NetbirdSetupPanel } from "./NetbirdSetupPanel";
import { HostKeyConflictPanel } from "./HostKeyConflictPanel";
import { AgentWaitPanel } from "./AgentWaitPanel";
import { AuthQuestionPanel } from "./AuthQuestionPanel";
import { useAuthPromptStore } from "@/stores/authPromptStore";
import { answerAuthPrompt } from "@/services/authPrompt";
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
import { RefusedLocalHost, RefusedProxyCommand, useLocalHostApproval, useProxyCommandApproval } from "@/components/shared/ProxyCommandApproval";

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
  localHostPrompt,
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

  const question = useAuthPromptStore((s) => s.prompts[sessionId]);
  const closeQuestion = useAuthPromptStore((s) => s.close);
  const answerQuestion = (answers: string[] | null) => {
    closeQuestion(sessionId);
    void answerAuthPrompt(sessionId, answers).catch(() => {});
  };

  const [choosing, setChoosing] = useState(false);
  useEffect(() => setChoosing(false), [identityPick]);
  const approval = useProxyCommandApproval(proxyCommandPrompt);
  const localApproval = useLocalHostApproval(localHostPrompt);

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
  const proxyCommandShown = isError && errorCode === "proxy-command-not-trusted" && !!proxyCommandPrompt;
  const localHostShown = isError && errorCode === "local-host-not-trusted" && !!localHostPrompt;
  // An error the user can fix in one click: the retry button does that first.
  const fix = !isError ? undefined
    : errorCode === "ssh-legacy-algorithms-required" && onEnableLegacyAlgorithms
      ? { label: t("terminal.overlay.connectionError.enableLegacyAndRetry"), run: onEnableLegacyAlgorithms, disabled: false }
      : localHostShown
        ? { label: t("terminal.overlay.connectionError.allowLocalHostAndRetry"), run: () => void localApproval.allow(), disabled: localApproval.saving }
        : proxyCommandShown
          ? { label: t("terminal.overlay.connectionError.allowProxyCommandAndRetry"), run: () => void approval.allow(), disabled: approval.saving }
          : undefined;
  const checking = isConnecting && (netbirdChallenge || tailscaleAuth);
  const verify = tailscaleAuth?.state === "verify" ? tailscaleAuth : undefined;
  const checkUrl = netbirdChallenge?.verificationUri ?? verify?.url;
  const verifying = checking && !!checkUrl;
  const authDetail = tailscaleAuth?.state === "authenticating"
    ? "Tailscale SSH"
    : steps.find((step) => step.id === "authenticating")?.detail;
  const progressSteps = checking
    ? activateStep(steps, stepConfigs, "authenticating", authDetail)
    : steps;
  const setupNetbird = isError && errorCode === "ssh-netbird-sso-required" && onNetbirdLogin;
  const showSpecialPanel =
    setupNetbird || checking || (conflict && !isError) || (question && !isError) || showIdentityPick || showChooser || showVaultError || showPassphrasePrompt || showUsernamePrompt || showAuthPrompt;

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
        <div className={`flex max-w-full flex-col items-center gap-6 text-center ${verifying ? "@container w-lg" : "w-80"} ${checking ? "max-h-full overflow-y-auto px-2 py-3" : ""}`}>
          <ConnectionHeader
            icon={icon}
            name={name}
            subtitle={subtitle}
            isConnecting={isConnecting}
            showSpecialPanel={!!showSpecialPanel}
          />

          {conflict && !isError ? (
            <HostKeyConflictPanel conflict={conflict} resolving={resolving} onResolve={(action) => void resolveConflict(action)} />
          ) : question?.event.agent && !isError ? (
            <AgentWaitPanel event={question.event} onCancel={() => answerQuestion(null)} />
          ) : question && !isError ? (
            <AuthQuestionPanel
              key={question.seq}
              event={question.event}
              fillCode={question.fillCode}
              onSubmit={(answers) => answerQuestion(answers)}
              onCancel={() => answerQuestion(null)}
            />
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
          ) : status === "disconnected" ? (
            <DisconnectedPanel onReconnect={onRetry} onDismiss={onDismiss} />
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
                  question={localHostShown ? t("terminal.overlay.connectionError.localHostTitle") : undefined}
                  errorMessage={localHostShown
                    ? t("terminal.overlay.connectionError.localHostNotAllowed")
                    : proxyCommandShown
                      ? t("terminal.overlay.connectionError.proxyCommandNotAllowed")
                      : errorMessage}
                  detail={localHostShown && localHostPrompt
                    ? <RefusedLocalHost command={localHostPrompt.command} error={localApproval.error} />
                    : proxyCommandShown && proxyCommandPrompt
                      ? <RefusedProxyCommand command={proxyCommandPrompt.command} error={approval.error} />
                      : undefined}
                  retryLabel={fix?.label}
                  retryDisabled={fix?.disabled}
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
