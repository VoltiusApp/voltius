import { isUnixSocketPath } from "@/utils/tunnelFormat";
import i18n from "@/i18n";

export function connectionDisplayName(c: {
  name?: string;
  username?: string;
  host?: string;
  port?: number;
  connection_type?: string;
  serial_port?: string;
  database?: { engine: string; sqlite_path?: string };
}): string {
  if (c.connection_type === "serial") {
    return c.name?.trim() || c.serial_port || i18n.t("common.serialDevice");
  }
  if (c.connection_type === "database" && c.database?.engine === "sqlite") {
    return c.name?.trim() || c.database.sqlite_path || "SQLite";
  }
  if (c.connection_type === "web") {
    return c.name?.trim() || `${c.host ?? ""}:${c.port ?? ""}`;
  }
  // A Unix socket path has no port.
  if (isUnixSocketPath(c.host ?? "")) return c.name?.trim() || `${c.username ?? ""}@${c.host}`;
  return c.name?.trim() || `${c.username ?? ""}@${c.host ?? ""}:${c.port ?? ""}`;
}
