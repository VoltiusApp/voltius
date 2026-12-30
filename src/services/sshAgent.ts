import { invoke } from "@/lib/invoke";

/** Mirrors `AgentKey` in src-tauri/src/ssh/agent.rs. */
export interface AgentKey {
  /** `algorithm base64`, as `SshAgentLogin.key` stores it. */
  public_key: string;
  comment: string;
  fingerprint: string;
}

export async function sshAgentKeys(): Promise<AgentKey[]> {
  return (await invoke<AgentKey[] | undefined>("ssh_agent_keys")) ?? [];
}

/** Where this device finds its agent; empty for the system's own. */
export async function sshAgentPath(): Promise<string> {
  return (await invoke<string | undefined>("ssh_agent_path")) ?? "";
}

/** The same as a value for `SSH_AUTH_SOCK`; undefined for the system's own. */
export async function sshAgentSocket(): Promise<string | undefined> {
  return (await invoke<string | null | undefined>("ssh_agent_socket")) ?? undefined;
}

export function setSshAgentPath(path: string): Promise<void> {
  return invoke<void>("ssh_agent_set_path", { path });
}
