import type { ActiveTunnel, PortForwardingRule, TunnelType } from "@/types";

export function formatRuleLabel(rule: PortForwardingRule): string {
  return formatTunnelLabel(rule.tunnel_type ?? "local", {
    localPort: rule.local_port,
    remotePort: rule.remote_port,
    remoteHost: rule.remote_host,
    bindHost: rule.bind_host ?? "127.0.0.1",
    targetHost: rule.target_host ?? "127.0.0.1",
  });
}

export function formatActiveTunnelLabel(tunnel: ActiveTunnel): string {
  return formatTunnelLabel(tunnel.tunnel_type ?? "local", {
    localPort: tunnel.local_port,
    remotePort: tunnel.remote_port,
    remoteHost: tunnel.remote_host,
    bindHost: tunnel.bind_host ?? "127.0.0.1",
    targetHost: tunnel.target_host ?? "127.0.0.1",
  });
}

const LOOPBACK_HOSTS = new Set(["", "127.0.0.1", "localhost", "::1"]);
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::"]);

export const isUnixSocketPath = (host: string): boolean => host.startsWith("/");

/** A local tunnel to an absolute path targets a Unix socket on the server, which has no port. */
export const isSocketTarget = (tunnelType: TunnelType | undefined, host: string): boolean =>
  tunnelType === "local" && isUnixSocketPath(host.trim());

/** Mirrors the backend check: within sockaddr_un's 107 bytes, no control characters. */
export function unixSocketPathProblem(path: string): "length" | "control" | null {
  if (new TextEncoder().encode(path).length > 107) return "length";
  // eslint-disable-next-line no-control-regex
  return /[\x00-\x1f\x7f-\x9f]/.test(path) ? "control" : null;
}

export function bareHost(host: string | undefined): string {
  return (host ?? "").trim().replace(/^\[|\]$/g, "");
}

/** The host as it goes in front of `:port`. An IPv6 literal gets brackets, or its last group would read as the port. */
export function bracketHost(host: string | undefined): string {
  const bare = bareHost(host);
  return bare.includes(":") && !isUnixSocketPath(bare) ? `[${bare}]` : bare;
}

export function isLoopbackHost(host: string | undefined): boolean {
  return LOOPBACK_HOSTS.has(bareHost(host));
}

export function isWildcardHost(host: string | undefined): boolean {
  return WILDCARD_HOSTS.has(bareHost(host));
}

function listenerLabel(bindHost: string, port: number): string {
  return isLoopbackHost(bindHost) ? String(port) : `${bracketHost(bindHost)}:${port}`;
}

function formatTunnelLabel(
  type: TunnelType,
  opts: { localPort: number; remotePort: number; remoteHost: string; bindHost: string; targetHost: string },
): string {
  switch (type) {
    case "remote":
      return `${bracketHost(opts.bindHost)}:${opts.remotePort} → ${bracketHost(opts.targetHost)}:${opts.localPort}`;
    case "dynamic":
      return isLoopbackHost(opts.bindHost) ? `:${opts.localPort} (SOCKS5)` : `${bracketHost(opts.bindHost)}:${opts.localPort} (SOCKS5)`;
    default:
      return `${listenerLabel(opts.bindHost, opts.localPort)} → ${isUnixSocketPath(opts.remoteHost) ? opts.remoteHost : `${bracketHost(opts.remoteHost)}:${opts.remotePort}`}`;
  }
}

const HTTP_PORTS = new Set([80, 3000, 3001, 4000, 4200, 5000, 5173, 5174, 8000, 8008, 8080, 8888]);
const HTTPS_PORTS = new Set([443, 8443]);

/** Returns an HTTP URL only for local tunnels where remotePort identifies the service. */
export function getLocalTunnelHttpUrl(
  tunnelType: TunnelType,
  remotePort: number,
  localPort: number,
  bindHost?: string,
): string | null {
  if (tunnelType !== "local") return null;
  const host = browsableHost(bindHost);
  if (HTTP_PORTS.has(remotePort)) return `http://${host}:${localPort}`;
  if (HTTPS_PORTS.has(remotePort)) return `https://${host}:${localPort}`;
  return null;
}

// A listener bound to one address does not answer on localhost.
function browsableHost(bindHost: string | undefined): string {
  if (isLoopbackHost(bindHost) || isWildcardHost(bindHost)) return "localhost";
  return bracketHost(bindHost);
}
