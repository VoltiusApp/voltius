import type { ConnectionType, DatabaseEngine, DatabaseSettings } from "@/types";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { DESKTOP_DEFAULT_PORT, TELNET_DEFAULT_PORT } from "@/utils/connectionType";

export type Protocol = "ssh" | "ftp" | "webdav" | "web" | "database" | "vnc" | "rdp" | "telnet" | "local";

const PROTOCOLS: readonly ConnectionType[] = ["ftp", "webdav", "web", "database", "vnc", "rdp", "telnet", "local"];

export const initialProtocol = (type?: ConnectionType): Protocol =>
  type && PROTOCOLS.includes(type) ? (type as Protocol) : "ssh";

export const DEFAULT_PORT = { ssh: 22, ftp: 21, web: 443, telnet: TELNET_DEFAULT_PORT, local: 0, ...DESKTOP_DEFAULT_PORT } as const;

const KNOWN_DEFAULT_PORTS = new Set<number>([
  ...Object.values(DEFAULT_PORT),
  ...Object.values(DATABASE_ENGINE).flatMap((e) => e.port ?? []),
]);

export function defaultPortOf(protocol: Exclude<Protocol, "webdav">, engine: DatabaseEngine): number | "" {
  return protocol === "database" ? (DATABASE_ENGINE[engine].port ?? "") : DEFAULT_PORT[protocol];
}

export function followDefaultPort(port: number | "", next: number | ""): number | "" {
  return port === "" || KNOWN_DEFAULT_PORTS.has(port) ? next : port;
}

export const NEW_DATABASE: DatabaseSettings = { engine: "postgres", tls_mode: "verify", show_all_databases: true };

const trimmed = (text: string | undefined) => text?.trim() || undefined;

export function databaseSettingsForSave(s: DatabaseSettings): DatabaseSettings {
  const shared = { engine: s.engine, read_only: s.read_only || undefined, environment: s.environment };
  if (s.engine === "sqlite") return { ...shared, sqlite_path: trimmed(s.sqlite_path) };
  const shown = s.show_all_databases ? [] : [...new Set((s.shown_databases ?? []).map((n) => n.trim()).filter(Boolean))];
  return {
    ...shared,
    database: trimmed(s.database),
    tls_mode: s.tls_mode,
    ca_pem: trimmed(s.ca_pem),
    client_cert_pem: DATABASE_ENGINE[s.engine].clientCertificates ? trimmed(s.client_cert_pem) : undefined,
    container: s.container,
    show_all_databases: s.show_all_databases || undefined,
    shown_databases: shown.length ? shown : undefined,
  };
}
