import { useState } from "react";
import { useTranslation } from "react-i18next";
import { appToast } from "@/services/appToast";
import { describeError } from "@/services/backendErrors";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import type { Connection } from "@/types";
import type { UnsavedDatabaseSecrets } from "@/services/database";

/** Opens and closes a database host's connection, toasting the outcome. */
export function useDatabaseTest() {
  const { t } = useTranslation();
  const [testing, setTesting] = useState(false);
  const test = async (conn: Connection, unsaved: UnsavedDatabaseSecrets = {}) => {
    setTesting(true);
    try {
      const { dbClose, openDatabase } = await import("@/services/database");
      const sessionId = await openDatabase(conn, { unsaved });
      await dbClose(sessionId).catch(() => {});
      appToast("success", t("database.form.testSucceeded", { name: connectionDisplayName(conn) }));
    } catch (err) {
      appToast("error", t("database.form.testFailed", { error: describeError(err, t) }));
    } finally {
      setTesting(false);
    }
  };
  return { testing, test };
}
