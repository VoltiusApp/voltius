import { isUnixSocketPath } from "@/utils/tunnelFormat";
import { isDesktopProtocol, hostAndPort } from "@/utils/connectionType";
import { localShellName } from "@/utils/localHost";
import i18n from "@/i18n";

export function connectionDisplayName(c: {
  name?: string;
  username?: string;
  host?: string;
  port?: number;
  connection_type?: string;
  serial_port?: string;
  database?: { engine: string; sqlite_path?: string };
  local?: { shell?: string; startup_command?: string };
}): string {
  if (c.connection_type === "serial") {
    return c.name?.trim() || c.serial_port || i18n.t("common.serialDevice");
  }
  if (c.connection_type === "local") {
    return c.name?.trim() || localShellName(c.local) || i18n.t("connections.form.protocolLocal");
  }
  if (c.connection_type === "database" && c.database?.engine === "sqlite") {
    return c.name?.trim() || c.database.sqlite_path || "SQLite";
  }
  if (c.connection_type === "web" || c.connection_type === "telnet" || isDesktopProtocol(c)) {
    return c.name?.trim() || hostAndPort(c);
  }
  const host = c.host ?? "";
  const address = isUnixSocketPath(host) ? host : `${host}:${c.port ?? ""}`;
  return c.name?.trim() || `${c.username ?? ""}@${address}`;
}
