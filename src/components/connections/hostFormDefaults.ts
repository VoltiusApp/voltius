import type { ConnectionType, DatabaseEngine, DatabaseSettings } from "@/types";
import { DATABASE_ENGINES, databaseDefaultPort } from "@/utils/connectionType";

export type Protocol = "ssh" | "ftp" | "webdav" | "web" | "database";

const PROTOCOLS: readonly ConnectionType[] = ["ftp", "webdav", "web", "database"];

export const initialProtocol = (type?: ConnectionType): Protocol =>
  type && PROTOCOLS.includes(type) ? (type as Protocol) : "ssh";

export const DEFAULT_PORT = { ssh: 22, ftp: 21, web: 443 } as const;

const KNOWN_DEFAULT_PORTS = new Set<number>([
  ...Object.values(DEFAULT_PORT),
  ...DATABASE_ENGINES.flatMap((e) => databaseDefaultPort(e) ?? []),
]);

export function defaultPortOf(protocol: Exclude<Protocol, "webdav">, engine: DatabaseEngine): number | "" {
  return protocol === "database" ? (databaseDefaultPort(engine) ?? "") : DEFAULT_PORT[protocol];
}

/** Keeps a port the user typed; an empty or any protocol's default port follows the new default. */
export function followDefaultPort(port: number | "", next: number | ""): number | "" {
  return port === "" || KNOWN_DEFAULT_PORTS.has(port) ? next : port;
}

export const NEW_DATABASE: DatabaseSettings = { engine: "postgres", tls_mode: "verify" };

/** What a database host saves: only the fields its engine reads, blanks dropped. */
export function databaseSettingsForSave(s: DatabaseSettings): DatabaseSettings {
  const shared = { engine: s.engine, read_only: s.read_only || undefined, environment: s.environment };
  if (s.engine === "sqlite") return { ...shared, sqlite_path: s.sqlite_path?.trim() || undefined };
  return { ...shared, database: s.database?.trim() || undefined, tls_mode: s.tls_mode, ca_pem: s.ca_pem?.trim() || undefined };
}
