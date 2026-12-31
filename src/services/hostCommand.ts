import type { Connection, HostCommandMode } from "@/types";

export type HostCommandSlot = "pre" | "post";

export type HostCommand =
  | { kind: "inline"; text: string }
  | { kind: "snippet"; id: string }
  | null;

/** Hosts saved before the global pre-command keep their own; the rest follow it. A
 *  serial port is often a login prompt or a bootloader, where a shell command does no
 *  good, so serial hosts opt in rather than following it by default. */
export function preCommandMode(conn: Connection): HostCommandMode {
  if (conn.pre_command_mode) return conn.pre_command_mode;
  if (conn.connection_type === "serial") return "custom";
  return conn.pre_command?.trim() || conn.pre_snippet_id ? "custom" : "inherit";
}

/** Snippet mode wins if both are somehow set, so the invariant is decided here
 *  rather than at each call site. `globalPre` is the shared command a host runs
 *  while it follows the global one; a host's own fields win once it is custom. */
export function resolveHostCommand(conn: Connection, slot: HostCommandSlot, globalPre = ""): HostCommand {
  if (slot === "pre" && preCommandMode(conn) === "inherit") {
    const text = globalPre.trim();
    return text ? { kind: "inline", text } : null;
  }

  const snippetId = slot === "pre" ? conn.pre_snippet_id : conn.post_snippet_id;
  if (snippetId) return { kind: "snippet", id: snippetId };

  const text = (slot === "pre" ? conn.pre_command : conn.post_command)?.trim();
  if (text) return { kind: "inline", text };

  return null;
}

/** What the backend should be handed for a slot. Snippet mode yields undefined:
 *  the sequence runs frontend-side once the session is up. */
export function inlineCommandForBackend(conn: Connection, slot: HostCommandSlot, globalPre = ""): string | undefined {
  const cmd = resolveHostCommand(conn, slot, globalPre);
  return cmd?.kind === "inline" ? cmd.text : undefined;
}
