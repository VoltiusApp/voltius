import type { Connection, ConnectionType, TerminalSession } from "@/types";
import type { PluginConnection, PluginSession } from "@/plugins/api";
import { managedAliasOf } from "@/stores/sshConfigStore";
import { effectiveProxy } from "@/services/proxy";

/** Hosts Voltius opens without its proxy setting. */
const NEVER_PROXIED: ReadonlySet<ConnectionType | undefined> = new Set(["ftp", "web", "serial", "local"]);

/** Whether Voltius reaches the host through jump hosts or a proxy, its own or
 *  the global one, which a local CLI doesn't do by itself. */
export function hasCustomRoute(c: Pick<Connection, "connection_type" | "jump_hosts" | "proxy">): boolean {
  if (c.jump_hosts?.length) return true;
  if (NEVER_PROXIED.has(c.connection_type)) return false;
  const proxy = effectiveProxy(c.proxy);
  if ("command" in proxy && proxy.command !== undefined) return true;
  return proxy.mode !== "none" && proxy.mode !== "direct";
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
