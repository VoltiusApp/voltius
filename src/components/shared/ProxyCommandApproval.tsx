import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import { trustProxyCommand, type ProxyCommandPrompt } from "@/services/proxyCommandTrust";
import { trustLocalHost, type LocalHostPrompt } from "@/services/localHostTrust";

export interface CommandApprovalState {
  allow: () => Promise<void>;
  saving: boolean;
  error?: string;
}

interface ApprovalPrompt {
  command: string;
  retry: () => unknown;
}

/** Allows the refused value on this device, then retries; a failed save is shown, not swallowed. */
function useTrustApproval(
  prompt: ApprovalPrompt | undefined,
  trust: (command: string) => Promise<void>,
  errorKey: string,
): CommandApprovalState {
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
      await trust(prompt.command);
    } catch (e) {
      setError(t(errorKey, { error: describeError(e, t) }));
      return;
    } finally {
      busy.current = false;
      setSaving(false);
    }
    await prompt.retry();
  }, [prompt, trust, errorKey, t]);
  return { allow, saving, error };
}

export function useProxyCommandApproval(prompt: ProxyCommandPrompt | undefined): CommandApprovalState {
  return useTrustApproval(prompt, trustProxyCommand, "terminal.overlay.connectionError.allowProxyCommandFailed");
}

export function useLocalHostApproval(prompt: LocalHostPrompt | undefined): CommandApprovalState {
  return useTrustApproval(prompt, trustLocalHost, "terminal.overlay.connectionError.allowLocalHostFailed");
}

export function RefusedCommand({ text, testId, error }: { text: string; testId: string; error?: string }) {
  return (
    <>
      <code
        data-testid={testId}
        className="block mt-2 px-2 py-1.5 rounded text-left text-xs font-mono break-all whitespace-pre-wrap max-h-48 overflow-y-auto text-(--t-text-primary) bg-(--t-bg-card)"
      >
        {text}
      </code>
      {error && <p role="alert" className="mt-1 text-xs text-(--t-status-error)">{error}</p>}
    </>
  );
}

export function RefusedProxyCommand({ command, error }: { command: string; error?: string }) {
  return <RefusedCommand text={command} testId="refused-proxy-command" error={error} />;
}

export function RefusedLocalHost({ details, error }: { details: string; error?: string }) {
  return <RefusedCommand text={details} testId="refused-local-host" error={error} />;
}

function Approval({ prompt, text, trust, errorKey, labelKey, allowKey, testId }: {
  prompt: ApprovalPrompt;
  text: string;
  trust: (command: string) => Promise<void>;
  errorKey: string;
  labelKey: string;
  allowKey: string;
  testId: string;
}) {
  const { t } = useTranslation();
  const { allow, saving, error } = useTrustApproval(prompt, trust, errorKey);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.scrollIntoView?.({ block: "nearest" }), [prompt.command, error]);
  return (
    <div ref={ref} className="flex flex-col gap-1 text-left">
      <p className="text-xs text-(--t-status-error)">{t(labelKey)}</p>
      <RefusedCommand text={text} testId={testId} error={error} />
      <button
        type="button"
        disabled={saving}
        onClick={() => void allow()}
        className="self-start mt-1 text-xs text-accent hover:text-accent/80 transition-colors underline disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {t(allowKey)}
      </button>
    </div>
  );
}

/** The refusal with its own Allow button, for surfaces without the connection overlay. */
export function ProxyCommandApproval({ prompt }: { prompt: ProxyCommandPrompt }) {
  return (
    <Approval
      prompt={prompt}
      text={prompt.command}
      trust={trustProxyCommand}
      errorKey="terminal.overlay.connectionError.allowProxyCommandFailed"
      labelKey="terminal.overlay.connectionError.proxyCommandNotAllowed"
      allowKey="terminal.overlay.connectionError.allowProxyCommandAndRetry"
      testId="refused-proxy-command"
    />
  );
}

export function LocalHostApproval({ prompt }: { prompt: LocalHostPrompt }) {
  return (
    <Approval
      prompt={prompt}
      text={prompt.details}
      trust={trustLocalHost}
      errorKey="terminal.overlay.connectionError.allowLocalHostFailed"
      labelKey="terminal.overlay.connectionError.localHostNotAllowed"
      allowKey="terminal.overlay.connectionError.allowLocalHostAndRetry"
      testId="refused-local-host"
    />
  );
}
