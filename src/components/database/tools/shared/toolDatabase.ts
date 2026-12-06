import type { Connection } from "@/types";
import { hasOwnSchema, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { connectionDisplayName } from "@/utils/connectionDisplayName";

export const toolDatabase = (session: DbSessionState, tab: DbQueryTab): string | null => tab.database ?? session.databases?.default ?? null;

export const toolDatabaseName = (session: DbSessionState, tab: DbQueryTab, connection: Connection) =>
  toolDatabase(session, tab) || connectionDisplayName(connection);

/** A server-level MySQL or MariaDB tab has no database to dump or restore into. */
export const needsDatabase = (session: DbSessionState, tab: DbQueryTab) => tab.database === null && !hasOwnSchema(session);
