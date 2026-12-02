import i18n from "i18next";
import { tlsModeOf } from "@/lib/database/client";
import { buildConnectionUrl } from "@/lib/database/connectionUrl";
import type { SavedConnection } from "@/lib/database/profiles";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { writeClipboard } from "@/utils/clipboard";

export function notify(message: string, severity: "success" | "error" | "info") {
  useNotificationStore.getState().addToast({
    source: APP_SOURCE,
    type: "toast",
    message,
    severity,
    duration: severity === "error" ? 6000 : 3000,
  });
}

/** Connection URL without the password; SQLite copies the file path. */
export function connectionUrlOf(row: SavedConnection): string {
  const p = row.profile;
  if (p.engine === "sqlite") return row.sqliteFile ?? "";
  return buildConnectionUrl({
    engine: p.engine,
    host: p.host,
    port: p.port,
    database: p.database,
    user: p.user,
    tlsMode: tlsModeOf(p),
    applicationName: p.applicationName,
    connectTimeout: p.connectTimeout,
  });
}

export async function copyConnectionUrl(row: SavedConnection) {
  try {
    await writeClipboard(connectionUrlOf(row));
    notify(i18n.t("database.connections.toast.urlCopied", { name: row.name }), "success");
  } catch (e) {
    notify(i18n.t("database.connections.toast.copyFailed", { detail: e instanceof Error ? e.message : String(e) }), "error");
  }
}
