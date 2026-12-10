import { isUnixSocketPath } from "@/utils/tunnelFormat";
import { isDesktopProtocol } from "@/utils/connectionType";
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
  if (c.connection_type === "web" || isDesktopProtocol(c)) {
    return c.name?.trim() || `${c.host ?? ""}:${c.port ?? ""}`;
  }
  const host = c.host ?? "";
  const address = isUnixSocketPath(host) ? host : `${host}:${c.port ?? ""}`;
  return c.name?.trim() || `${c.username ?? ""}@${address}`;
}
