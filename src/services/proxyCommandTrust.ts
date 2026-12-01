import { invoke } from "@/lib/invoke";
import { backendErrorCode, backendErrorParams, type BackendErrorCode, type ErrorParams } from "@/services/backendErrors";

export function trustProxyCommand(command: string): Promise<void> {
  return invoke<void>("proxy_command_trust", { command });
}

export async function trustedProxyCommands(): Promise<string[]> {
  return (await invoke<string[] | undefined>("proxy_command_trusted")) ?? [];
}

export function revokeProxyCommand(command: string): Promise<void> {
  return invoke<void>("proxy_command_revoke", { command });
}

export interface ProxyCommandPrompt {
  command: string;
  retry: () => unknown;
}

type Failure = { errorCode?: BackendErrorCode | null; errorParams?: ErrorParams };

function refusedCommand(failure: Failure): string | undefined {
  return failure.errorCode === "proxy-command-not-trusted" ? failure.errorParams?.command || undefined : undefined;
}

function failureOf(e: unknown): Failure {
  return { errorCode: backendErrorCode(e), errorParams: backendErrorParams(e) };
}

export function refusedProxyCommandOf(e: unknown): string | undefined {
  return refusedCommand(failureOf(e));
}

/**
 * The offer to allow the command a connect was refused for. The command comes
 * from the refusal, never from the host record, which sync may have changed since.
 */
export function proxyCommandPromptOf(failure: Failure, retry: () => unknown): ProxyCommandPrompt | undefined {
  const command = refusedCommand(failure);
  return command ? { command, retry } : undefined;
}

export function proxyCommandPromptOfError(e: unknown, retry: () => unknown): ProxyCommandPrompt | undefined {
  return proxyCommandPromptOf(failureOf(e), retry);
}
