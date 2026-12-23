import type { Connection, TerminalSession } from "@/types";
import type { PluginConnection, PluginSession } from "@/plugins/api";
import { managedAliasOf } from "@/stores/sshConfigStore";

/** Whether the connection routes through jump hosts or a non-direct proxy —
 *  something a local CLI can only follow via its own ssh-config entry. */
export function hasCustomRoute(c: Pick<Connection, "jump_hosts" | "proxy">): boolean {
  if (c.jump_hosts?.length) return true;
  const proxy = c.proxy;
  return !!proxy && (proxy.mode !== "direct" || !!proxy.command?.trim());
}

/** The session shape plugins see; `sessions.list` and `getActive` must not drift apart. */
export function toPluginSession(s: TerminalSession): PluginSession {
  return {
    id: s.id,
    connectionId: s.connectionId,
    connectionName: s.connectionName,
    status: s.status,
    type: s.type,
    localShell: s.localShell,
    title: s.title,
    locked: s.locked,
    ...(s.containerExec ? { containerExec: true } : {}),
  };
}

/** Enrich a stored connection with derived, read-only discovery fields. */
export function pluginConnectionView(c: Connection): PluginConnection {
  const alias = managedAliasOf(c.id);
  return {
    ...(c as unknown as PluginConnection),
    ...(alias ? { sshConfigAlias: alias } : {}),
    customRoute: hasCustomRoute(c),
  };
}
