import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { SLOW_RETRY_MS, type ReconnectWait } from "@/stores/reconnectBackoffCore";
import { useDismissBlocked } from "./dismissBlocked";
import { reasonTitle } from "@/components/shared/greyed";

function PanelActions({
  retryLabel,
  retryDisabled,
  onRetry,
  dismissLabel,
  onDismiss,
}: {
  retryLabel: string;
  retryDisabled?: boolean;
  onRetry?: () => void;
  dismissLabel?: string;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();
  const dismissBlocked = useDismissBlocked();
  return (
    <div className="mt-2 flex items-center gap-3 justify-center">
      {onRetry && (
        <button
          onClick={onRetry}
          disabled={retryDisabled}
          className="text-xs text-accent hover:text-accent/80 transition-colors underline disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {retryLabel}
        </button>
      )}
      <button
        onClick={onDismiss}
        disabled={!!dismissBlocked}
        {...reasonTitle(dismissBlocked)}
        className="text-xs text-text-muted hover:text-text-primary transition-colors underline disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {dismissLabel ?? t("terminal.overlay.connectionError.dismiss")}
      </button>
    </div>
  );
}

export function ReconnectWaitPanel({
  wait,
  onRetryNow,
  onDismiss,
}: {
  wait: ReconnectWait;
  onRetryNow?: () => void;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="w-full p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20 text-center">
      <p className="text-yellow-400 text-sm font-medium">{t(`terminal.overlay.reconnectWait.${wait}.title`)}</p>
      <p className="text-text-muted text-xs mt-1">
        {t(`terminal.overlay.reconnectWait.${wait}.subtitle`, { seconds: SLOW_RETRY_MS / 1000 })}
      </p>
      <PanelActions
        retryLabel={t("terminal.overlay.reconnectWait.retryNow")}
        onRetry={wait === "slow" ? onRetryNow : undefined}
        onDismiss={onDismiss}
      />
    </div>
  );
}

/** A session the user ended themselves, so nothing here looks like a failure. */
export function DisconnectedPanel({ onReconnect, onDismiss }: { onReconnect?: () => void; onDismiss?: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="status" className="w-full p-3 rounded-lg border bg-(--t-bg-elevated) border-(--t-border)">
      <p className="text-(--t-text-bright) text-sm font-medium">{t("desktop.disconnected")}</p>
      <PanelActions
        retryLabel={t("panes.header.reconnect")}
        onRetry={onReconnect}
        dismissLabel={t("terminal.overlay.reconnectBanner.closeTab")}
        onDismiss={onDismiss}
      />
    </div>
  );
}

export function ConnectionErrorPanel({
  question,
  errorMessage,
  detail,
  retryLabel,
  retryDisabled,
  onRetry,
  onDismiss,
}: {
  /** Title of a refusal that only waits for the user's yes; it is not shown as a failure. */
  question?: string;
  errorMessage?: string;
  detail?: ReactNode;
  retryLabel?: string;
  retryDisabled?: boolean;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={`w-full p-3 rounded-lg border ${question ? "bg-(--t-bg-elevated) border-(--t-border)" : "bg-red-600/10 border-red-600/20"}`}>
      <p className={`${question ? "text-(--t-text-bright)" : "text-status-error"} text-sm font-medium`}>{question ?? t("terminal.overlay.connectionError.title")}</p>
      {errorMessage && (
        <p className={`${question ? "text-(--t-text-secondary)" : "text-status-error/80"} text-xs mt-1 wrap-break-word`}>{errorMessage}</p>
      )}
      {detail}
      <PanelActions
        retryLabel={retryLabel ?? t("terminal.overlay.connectionError.retry")}
        retryDisabled={retryDisabled}
        onRetry={onRetry}
        onDismiss={onDismiss}
      />
    </div>
  );
}

/** Slim reconnect bar over a terminal that stays visible and scrollable (mobile). */
export function ReconnectBanner({
  wait,
  onRetryNow,
  onDismiss,
}: {
  wait?: ReconnectWait;
  onRetryNow?: () => void;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();
  const dismissBlocked = useDismissBlocked();
  return (
    <>
      <div aria-hidden className="absolute inset-0 z-10 pointer-events-none"
        style={{ background: "color-mix(in srgb, var(--t-bg-terminal) 45%, transparent)" }} />
      <div data-reconnect-banner role="status"
        className="absolute inset-x-0 top-0 z-30 flex items-center gap-2.5 pl-3 pr-2 py-2 border-b"
        style={{ background: "var(--t-bg-chrome)", borderColor: "var(--t-border)" }}>
        <Icon icon={wait === "offline" ? "lucide:wifi-off" : "lucide:loader-circle"} width={16}
          className={wait === "offline" ? "shrink-0 text-yellow-400" : "shrink-0 animate-spin text-(--t-accent)"} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-(--t-text-bright) truncate">
            {wait ? t(`terminal.overlay.reconnectWait.${wait}.title`) : t("terminal.overlay.reconnectBanner.reconnecting")}
          </p>
          {wait && (
            <p className="text-xs text-(--t-text-secondary) truncate">
              {t(`terminal.overlay.reconnectWait.${wait}.subtitle`, { seconds: SLOW_RETRY_MS / 1000 })}
            </p>
          )}
        </div>
        {wait === "slow" && onRetryNow && (
          <button onClick={onRetryNow} className="vt-hit shrink-0 px-2.5 py-1.5 rounded-md text-xs font-medium"
            style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}>
            {t("terminal.overlay.reconnectWait.retryNow")}
          </button>
        )}
        <button onClick={onDismiss} disabled={!!dismissBlocked} {...reasonTitle(dismissBlocked)}
          className="vt-hit shrink-0 px-2.5 py-1.5 rounded-md text-xs font-medium text-(--t-text-primary) disabled:opacity-40"
          style={{ background: "var(--t-bg-card)", border: "1px solid var(--t-border)" }}>
          {t("terminal.overlay.reconnectBanner.closeTab")}
        </button>
      </div>
    </>
  );
}
