import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import { trustProxyCommand, type ProxyCommandPrompt } from "@/services/proxyCommandTrust";

export interface ProxyCommandApprovalState {
  allow: () => Promise<void>;
  saving: boolean;
  error?: string;
}

/** Allows the refused command on this device, then retries; a failed save is shown, not swallowed. */
export function useProxyCommandApproval(prompt: ProxyCommandPrompt | undefined): ProxyCommandApprovalState {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const allow = useCallback(async () => {
    if (!prompt || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await trustProxyCommand(prompt.command);
    } catch (e) {
      setError(t("terminal.overlay.connectionError.allowProxyCommandFailed", { error: describeError(e, t) }));
      return;
    } finally {
      busy.current = false;
      setSaving(false);
    }
    await prompt.retry();
  }, [prompt, t]);
  return { allow, saving, error };
}

export function RefusedProxyCommand({ command, error }: { command: string; error?: string }) {
  return (
    <>
      <code
        data-testid="refused-proxy-command"
        className="block mt-2 px-2 py-1.5 rounded text-left text-xs font-mono break-all whitespace-pre-wrap text-(--t-text-primary) bg-(--t-bg-card)"
      >
        {command}
      </code>
      {error && <p role="alert" className="mt-1 text-xs text-(--t-status-error)">{error}</p>}
    </>
  );
}

/** The refusal with its own Allow button, for surfaces without the connection overlay. */
export function ProxyCommandApproval({ prompt }: { prompt: ProxyCommandPrompt }) {
  const { t } = useTranslation();
  const { allow, saving, error } = useProxyCommandApproval(prompt);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.scrollIntoView?.({ block: "nearest" }), [prompt.command, error]);
  return (
    <div ref={ref} className="flex flex-col gap-1 text-left">
      <p className="text-xs text-(--t-status-error)">{t("terminal.overlay.connectionError.proxyCommandNotAllowed")}</p>
      <RefusedProxyCommand command={prompt.command} error={error} />
      <button
        type="button"
        disabled={saving}
        onClick={() => void allow()}
        className="self-start mt-1 text-xs text-accent hover:text-accent/80 transition-colors underline disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {t("terminal.overlay.connectionError.allowProxyCommandAndRetry")}
      </button>
    </div>
  );
}
