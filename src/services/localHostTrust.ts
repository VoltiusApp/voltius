import type { TFunction } from "i18next";
import { invoke } from "@/lib/invoke";
import type { BackendErrorCode, ErrorParams } from "@/services/backendErrors";

export interface LocalHostPrompt {
  /** Exact key the backend refused; sent back by Allow. Never taken from the host record. */
  command: string;
  retry: () => unknown;
}

export function trustLocalHost(command: string): Promise<void> {
  return invoke<void>("local_host_trust", { command });
}

export async function trustedLocalHosts(): Promise<string[]> {
  return (await invoke<string[] | undefined>("local_host_trusted")) ?? [];
}

export function revokeLocalHost(command: string): Promise<void> {
  return invoke<void>("local_host_revoke", { command });
}

type Failure = { errorCode?: BackendErrorCode | null; errorParams?: ErrorParams };

export function localHostPromptOf(failure: Failure, retry: () => unknown): LocalHostPrompt | undefined {
  if (failure.errorCode !== "local-host-not-trusted") return undefined;
  const command = failure.errorParams?.command;
  return command ? { command, retry } : undefined;
}

interface LocalHostSettings {
  shell?: string;
  cwd?: string;
  startup_command?: string;
  env?: Record<string, string>;
}

/** The settings a trust key names, read from the key itself so the text shown is what Allow approves. */
export function localHostDetails(command: string, t: TFunction): string {
  const { shell, cwd, startup_command, env = {} }: LocalHostSettings = JSON.parse(command);
  const none = t("terminal.overlay.connectionError.localHostNone");
  const line = (label: string, value: string | undefined, unset: string) => `${t(label)}: ${value ?? `(${unset})`}`;
  // Quoted so a `=` or space in a value cannot read as another setting.
  const variables = Object.entries(env).map(([key, value]) => `  ${JSON.stringify(key)} = ${JSON.stringify(value)}`);
  return [
    line("connections.form.localShell", shell, t("connections.form.localDefaultShell")),
    line("connections.form.localCwd", cwd, t("terminal.overlay.connectionError.localHostHomeDirectory")),
    line("connections.form.localStartupCommand", startup_command, none),
    line("connections.common.environmentVariables", variables.length ? "" : undefined, none).trimEnd(),
    ...variables,
  ].join("\n");
}
