import type { LocalSettings } from "@/types";

/** Basename of the configured shell, for compact labels. */
export function localShellName(local?: LocalSettings): string | undefined {
  const name = local?.shell?.trim().split(/[\\/]/).pop();
  return name || undefined;
}

/** One-line summary of what the local host runs: startup command, else shell. */
export function localHostSummary(local?: LocalSettings): string | undefined {
  return local?.startup_command?.trim() || local?.shell?.trim() || undefined;
}
