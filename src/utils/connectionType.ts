import type { TFunction } from "i18next";
import type { Connection, ConnectionType, DatabaseSettings, RdpSettings } from "@/types";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { DESKTOP_ICON, SFTP_ICON } from "@/lib/conceptIcons";
import { bracketHost } from "@/utils/tunnelFormat";

const SUPPORTED_TYPES = new Set<string>(Object.keys({
  ssh: true, serial: true, ftp: true, webdav: true, web: true, database: true, vnc: true, rdp: true, telnet: true, local: true,
} satisfies Record<ConnectionType, true>));

/** VNC is never probed: TigerVNC blacklists an address after a few connections that don't authenticate.
 *  Nor is Telnet: each probe takes one of the few vty slots of a switch or OLT, and lands in its log. */
export function probesReachability(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type !== "serial" && c.connection_type !== "vnc" && c.connection_type !== "telnet" && !isLocalProtocol(c);
}

export function hostAndPort(c: { host?: string; port?: number | string }): string {
  return `${bracketHost(c.host)}:${c.port ?? ""}`;
}

/** False for a host type saved by a newer version: it can't be opened or copied here. */
export function isSupportedConnectionType(c: Pick<Connection, "connection_type">): boolean {
  return !c.connection_type || SUPPORTED_TYPES.has(c.connection_type);
}

/** Why a host type saved by a newer version can't be opened, edited or copied here. */
export function newerVersionReason(c: Pick<Connection, "connection_type">, t: TFunction): string | undefined {
  return isSupportedConnectionType(c) ? undefined : t("common.error.hostNeedsNewerVersion");
}

export function isFileOnlyProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "ftp" || c.connection_type === "webdav";
}

/** Web hosts (HTTP/HTTPS) open a web UI in a webview: no terminal and no file browser. */
export function isWebProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "web";
}

export function isDatabaseProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "database";
}

export const TELNET_DEFAULT_PORT = 23;

export function isTelnetProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "telnet";
}

/** A terminal on this computer, opened with a local shell instead of a network dial. */
export function isLocalProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "local";
}

/** Serial and Telnet hosts carry bytes straight into a terminal: there is no shell to
 *  run SFTP, metrics, process lists or discovery through. */
export function isRawTerminalProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "serial" || isTelnetProtocol(c);
}

export const DESKTOP_DEFAULT_PORT = { vnc: 5900, rdp: 3389 } as const;

export type DesktopProtocol = keyof typeof DESKTOP_DEFAULT_PORT;

export function desktopProtocol({ connection_type: type }: { connection_type?: string }): DesktopProtocol | null {
  return type === "vnc" || type === "rdp" ? type : null;
}

export function isDesktopProtocol(c: { connection_type?: string }): boolean {
  return desktopProtocol(c) !== null;
}

export function desktopSettings(c: Pick<Connection, "connection_type" | "vnc" | "rdp">): RdpSettings | undefined {
  return c.connection_type === "rdp" ? c.rdp : c.vnc;
}

export function opensOwnPane(c: Pick<Connection, "connection_type">): boolean {
  return isWebProtocol(c) || isDatabaseProtocol(c) || isDesktopProtocol(c);
}

export function opensTerminal(c: Pick<Connection, "connection_type">): boolean {
  return isSupportedConnectionType(c) && !isFileOnlyProtocol(c) && !opensOwnPane(c);
}

/** Telnet hosts have none. Serial hosts are ruled out by each caller, which tells them apart differently.
 *  Local hosts reach the local machine through the terminal panel, not a saved SFTP target. */
export function hasFileBrowser(c: Pick<Connection, "connection_type">): boolean {
  return isSupportedConnectionType(c) && !opensOwnPane(c) && !isTelnetProtocol(c) && !isLocalProtocol(c);
}

/** A saved host whose terminal is a remote shell. */
export function isShellHost(c: Pick<Connection, "connection_type" | "serial_port">): boolean {
  return opensTerminal(c) && !isRawTerminalProtocol(c) && !isLocalProtocol(c) && !c.serial_port;
}

export function openIcon(c: Pick<Connection, "connection_type">): string {
  if (isFileOnlyProtocol(c)) return SFTP_ICON;
  if (isWebProtocol(c)) return "lucide:globe";
  if (isDatabaseProtocol(c)) return "lucide:database";
  if (isDesktopProtocol(c)) return DESKTOP_ICON;
  return "lucide:terminal";
}

type DatabaseHost = Pick<Connection, "host"> & { database?: Pick<DatabaseSettings, "engine" | "database" | "sqlite_path"> };

export function databasePreview({ host, database }: DatabaseHost): { user: string; target: string } {
  if (database?.engine === "sqlite") return { user: "", target: database.sqlite_path?.split(/[\\/]/).pop() ?? "" };
  return { user: database?.database ?? "", target: host };
}

export function databaseSubtitle({ host, database }: DatabaseHost): string {
  if (!database) return host;
  const target = database.engine === "sqlite" ? database.sqlite_path : database.database || host;
  return [DATABASE_ENGINE[database.engine].label, target].filter(Boolean).join(" · ");
}

export function webDefaultPort(secure: boolean | undefined): number {
  return secure ? 443 : 80;
}

/** URL a web host opens. Brackets a bare IPv6 literal and drops the scheme's default port. */
export function webUrl(c: Pick<Connection, "host" | "port" | "web_secure">): string {
  const port = c.port && c.port !== webDefaultPort(c.web_secure) ? `:${c.port}` : "";
  return `${c.web_secure ? "https" : "http"}://${bracketHost(c.host)}${port}/`;
}

export function protocolLabel(c: Pick<Connection, "connection_type" | "ftp_secure" | "web_secure" | "database">): string {
  switch (c.connection_type) {
    case "serial": return "SERIAL";
    case "ftp": return c.ftp_secure ? "FTPS" : "FTP";
    case "webdav": return "WebDAV";
    case "web": return c.web_secure ? "HTTPS" : "HTTP";
    case "database": return c.database ? DATABASE_ENGINE[c.database.engine].short : "DB";
    case "vnc": return "VNC";
    case "rdp": return "RDP";
    case "local": return "LOCAL";
    case "ssh":
    case undefined: return "SSH";
    default: return String(c.connection_type).toUpperCase();
  }
}

export interface WebdavTarget {
  url: string;
  host: string;
  port: number;
  secure: boolean;
}

/** Mirrors `DavBase::parse` in src-tauri/src/webdav/paths.rs. */
export function parseWebdavUrl(raw: string): WebdavTarget | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname || u.username || u.password || u.search || u.hash || raw.includes("?") || raw.includes("#")) return null;
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  const secure = u.protocol === "https:";
  return {
    url: u.toString(),
    host: u.hostname.replace(/^\[|\]$/g, ""),
    port: u.port ? Number(u.port) : secure ? 443 : 80,
    secure,
  };
}
