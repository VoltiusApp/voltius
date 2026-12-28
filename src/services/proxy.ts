import { invoke } from "@/lib/invoke";
import type { Connection, CustomProxyMode, ProxyMode, ProxyOverride } from "@/types";
import i18n from "@/i18n";
import { getSecret } from "@/services/vault";
import { firstHopConnection, resolveKnock, type KnockOverride, type KnockSpec } from "@/services/portKnock";
import { getGlobalProxy, type GlobalProxy } from "@/stores/connectivitySettingsStore";
import { isEnforcedLock } from "@/stores/policyStore";
import { GLOBAL_PROXY_PASSWORD_KEY, proxyPasswordKey } from "@/services/teamVaultSecretKeys";
import { BackendError } from "@/services/backendErrors";

export type ProxySpec =
  | { kind: "direct" }
  | { kind: "system" }
  | { kind: "command"; command: string }
  | { kind: CustomProxyMode; host: string; port: number; username?: string; password?: string };

/** The proxy select's value for a host that runs a `ProxyCommand`. */
export const PROXY_COMMAND_MODE = "command";

export interface ProxyFormValue {
  mode: string;
  host?: string;
  port?: number;
  username?: string;
  command?: string;
}

/** A host's stored proxy as the form shows it: a command is its own mode there. */
export function proxyFormValue(proxy: ProxyOverride | null | undefined): ProxyFormValue {
  if (!proxy) return { mode: "" };
  if (proxy.command !== undefined) return { mode: PROXY_COMMAND_MODE, command: proxy.command };
  return proxy;
}

/** The form's value as stored; `""` (inherit) clears the host's own proxy. */
export function proxyOverrideOf(value: ProxyFormValue): ProxyOverride | null {
  if (!value.mode) return null;
  if (value.mode === PROXY_COMMAND_MODE) return { mode: "direct", command: value.command ?? "" };
  const { mode, host, port, username } = value;
  return { mode: mode as ProxyMode, ...(host !== undefined && { host }), ...(port !== undefined && { port }), ...(username !== undefined && { username }) };
}

export const DEFAULT_PROXY_PORT: Record<CustomProxyMode, number> = { socks5: 1080, http: 8080, https: 443 };

export const isCustomProxyMode = (mode: string | undefined): mode is CustomProxyMode =>
  mode !== undefined && Object.prototype.hasOwnProperty.call(DEFAULT_PROXY_PORT, mode);

/** A host's own command with jump hosts would dial the first jump: refused, as an import never makes one. */
export function proxyCommandWithJumpHosts(proxy: ProxyOverride | null | undefined, jumpHostCount: number): boolean {
  return proxy?.command !== undefined && jumpHostCount > 0;
}

const proxyLocked = () => isEnforcedLock("appSettings.proxy");

/** The proxy setting that applies to a host: its own, or the global one if it has none or a policy enforces that. */
export function effectiveProxy(own: ProxyOverride | null | undefined): ProxyOverride | GlobalProxy {
  return (proxyLocked() ? undefined : own) ?? getGlobalProxy();
}

export async function resolveProxy(
  conn: Pick<Connection, "id" | "proxy"> & Partial<Pick<Connection, "connection_type" | "jump_hosts">>,
  overrides?: { proxy?: ProxyOverride | null; password?: string },
): Promise<ProxySpec | null> {
  const requested = overrides?.proxy !== undefined ? overrides.proxy : conn.proxy;
  const source = effectiveProxy(requested);
  const perHost = source === requested ? requested : undefined;
  const secretKey = perHost ? proxyPasswordKey(conn.id) : GLOBAL_PROXY_PASSWORD_KEY;
  // Only SSH dials its first hop through a program; any other host falls back to `mode`.
  if (perHost?.command !== undefined && (conn.connection_type ?? "ssh") === "ssh") {
    if (proxyCommandWithJumpHosts(perHost, conn.jump_hosts?.length ?? 0)) {
      throw new BackendError("proxy-command-with-jump-hosts", "A host with jump hosts can't also run a proxy command");
    }
    return { kind: "command", command: perHost.command.trim() };
  }
  switch (source.mode) {
    case "none":
      return null;
    case "direct":
      return { kind: "direct" };
    case "system":
      return { kind: "system" };
    case "socks5":
    case "http":
    case "https": {
      const host = source.host?.trim();
      if (!host) {
        throw new Error(i18n.t("connections.form.proxy.hostMissing", { kind: i18n.t(`connections.form.proxy.modes.${source.mode}`) }));
      }
      const password = (proxyLocked() ? undefined : overrides?.password) ?? (await getSecret(secretKey).catch(() => null)) ?? undefined;
      return {
        kind: source.mode,
        host,
        port: source.port || DEFAULT_PROXY_PORT[source.mode],
        ...(source.username ? { username: source.username } : {}),
        ...(password ? { password } : {}),
      };
    }
  }
}

export interface HopRoute { proxy: ProxySpec | null; knock: KnockSpec | null }

export async function resolveDirectHop(
  conn: Pick<Connection, "id" | "proxy" | "port_knock">,
  overrides?: { proxy?: ProxyOverride | null; password?: string; knock?: KnockOverride },
): Promise<HopRoute> {
  const [proxy, knock] = await Promise.all([resolveProxy(conn, overrides), resolveKnock(conn, overrides?.knock)]);
  return { proxy, knock };
}

export function firstHopProxy(conn: Connection): Promise<ProxySpec | null> {
  const dialed = firstHopConnection(conn);
  const ownCommand = conn.proxy?.command !== undefined;
  return resolveProxy(dialed?.proxy && !ownCommand ? dialed : conn);
}

export async function resolveFirstHop(conn: Connection): Promise<HopRoute> {
  const [proxy, knock] = await Promise.all([firstHopProxy(conn), resolveKnock(firstHopConnection(conn))]);
  return { proxy, knock };
}

export interface DetectedProxy {
  kind: CustomProxyMode;
  host: string;
  port: number;
}

export function detectSystemProxy(): Promise<DetectedProxy | null> {
  return invoke<DetectedProxy | null>("proxy_detect_system");
}
