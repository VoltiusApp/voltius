import { invoke } from "@/lib/invoke";
import { backendErrorCode, backendErrorParams, type BackendErrorCode, type ErrorParams } from "@/services/backendErrors";

export interface TrustedLocalHost {
  command: string;
  details: string;
}

export interface LocalHostPrompt {
  /** Exact key the backend refused; sent back by Allow. Never taken from the host record. */
  command: string;
  details: string;
  retry: () => unknown;
}

export function trustLocalHost(command: string): Promise<void> {
  return invoke<void>("local_host_trust", { command });
}

export async function trustedLocalHosts(): Promise<TrustedLocalHost[]> {
  return (await invoke<TrustedLocalHost[] | undefined>("local_host_trusted")) ?? [];
}

export function revokeLocalHost(command: string): Promise<void> {
  return invoke<void>("local_host_revoke", { command });
}

type Failure = { errorCode?: BackendErrorCode | null; errorParams?: ErrorParams };

export function localHostPromptOf(failure: Failure, retry: () => unknown): LocalHostPrompt | undefined {
  if (failure.errorCode !== "local-host-not-trusted") return undefined;
  const command = failure.errorParams?.command;
  const details = failure.errorParams?.details;
  return command && details ? { command, details, retry } : undefined;
}

export function localHostPromptOfError(e: unknown, retry: () => unknown): LocalHostPrompt | undefined {
  return localHostPromptOf({ errorCode: backendErrorCode(e), errorParams: backendErrorParams(e) }, retry);
}
