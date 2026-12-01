import { invoke } from "@/lib/invoke";

/**
 * Allows `command` on this device, then retries. Only the connection overlay's
 * button calls this, with the exact command the refusal named and the overlay
 * showed, never one read again from the host, which sync or an agent may have
 * changed since.
 */
export async function trustProxyCommandAndRetry(command: string, retry: () => unknown): Promise<void> {
  await invoke<void>("proxy_command_trust", { command });
  await retry();
}
