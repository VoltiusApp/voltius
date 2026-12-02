// What the explorer does with a database object: SQL templates into new query
// tabs, copying names and DDL, tool tabs, and running generated DDL (rename,
// truncate, drop, duplicate) through the session queue with the read-only and
// transaction guards. UI confirmation lives in ObjectActionDialog.
import i18n from "@/i18n";
import { contextFor } from "@/lib/database/sessionQueue";
import {
  objectDdl,
  qualifiedName,
  sqlTemplate,
  tableActionStatements,
} from "@/lib/database/metadata";
import type { ObjectRef, TableAction } from "@/lib/database/types";
import { fetchTableDetails, invalidateCatalog } from "@/stores/databaseCatalogStore";
import {
  findSession,
  objectKey,
  useDatabaseWorkbench,
  type WorkbenchSession,
} from "@/stores/databaseWorkbenchStore";
import { appToast } from "@/services/appToast";
import { notifyError } from "@/utils/notifyError";
import { writeClipboard } from "@/utils/clipboard";
import { closeTabsNow } from "../closeGuard";
import { runDdl } from "../sessionActions";
import { openQueryTab } from "../tabActions";

type Session = Pick<WorkbenchSession, "id" | "engine" | "database">;

export type TemplateKind = "select" | "insert" | "update" | "delete" | "count";

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs an explorer action and reports failure as a toast. */
export function attempt(action: () => Promise<unknown> | unknown): void {
  try {
    const result = action();
    if (result instanceof Promise) result.catch(notifyError);
  } catch (error) {
    notifyError(error);
  }
}

export async function openTemplate(session: Session, ref: ObjectRef, kind: TemplateKind) {
  const details = await fetchTableDetails(session, ref);
  const sql = sqlTemplate(session.engine, ref, details.columns.map((c) => c.name), kind);
  openQueryTab(session.id, sql);
}

/** Copies text to the clipboard and confirms with a toast. */
export async function copyText(text: string) {
  await writeClipboard(text);
  appToast("success", i18n.t("database.shared.copied"));
}

export function copyName(session: Session, ref: Pick<ObjectRef, "schema" | "name">) {
  return copyText(qualifiedName(session.engine, ref));
}

export async function copyDdl(session: Session, ref: ObjectRef) {
  return copyText(await objectDdl(contextFor(session), ref));
}

export function actionStatements(session: Session, ref: ObjectRef, action: TableAction): string[] {
  return tableActionStatements(session.engine, ref, action);
}

/**
 * Runs generated statements as one queued task (read-only guard and manual
 * commit per statement), then drops the schema's cached catalog.
 */
export async function runStatements(
  session: Session,
  label: string,
  statements: readonly string[],
  schema: string,
): Promise<void> {
  try {
    await runDdl(session, label, statements);
  } finally {
    // Even a failed script may have changed the schema before it stopped.
    invalidateCatalog(session.id, schema);
  }
}

/** Closes the tabs and pin of an object that no longer exists under this name. */
export function forgetObject(sessionId: string, ref: ObjectRef): void {
  const session = findSession(sessionId);
  if (!session) return;
  const tabIds = session.tabs
    .filter(
      (t) =>
        t.kind === "table" &&
        t.object.schema === ref.schema &&
        t.object.name === ref.name &&
        t.object.kind === ref.kind,
    )
    .map((t) => t.id);
  closeTabsNow(sessionId, tabIds);
  const key = objectKey(ref);
  if (session.pinned.includes(key)) useDatabaseWorkbench.getState().togglePin(sessionId, key);
}

export function refresh(sessionId: string, schema?: string): void {
  invalidateCatalog(sessionId, schema);
}
