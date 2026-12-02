// Opening and saving .sql files for the query tab (1 MiB limit like scripts).
import { saveSqlFile } from "@/lib/database/files";
import { fsReadFile, fsWriteFile } from "@/services/sftp";
import { openSystemDialog } from "@/services/systemDialog";
import { baseName } from "./queryTitle";

export const MAX_SQL_FILE_BYTES = 1024 * 1024;
const FILTERS = [{ name: "SQL", extensions: ["sql", "txt"] }];

export interface SqlFile {
  path: string;
  name: string;
}

export class SqlFileTooLargeError extends Error {
  constructor() {
    super("SQL file exceeds 1 MiB");
    this.name = "SqlFileTooLargeError";
  }
}

/** Maps backend read errors ({kind: "too_large"} etc.) to Error objects. */
function readError(error: unknown): Error {
  if (error && typeof error === "object" && "kind" in error) {
    const kind = (error as { kind: string }).kind;
    if (kind === "too_large") return new SqlFileTooLargeError();
    if ("message" in error) return new Error(String((error as { message: unknown }).message));
    return new Error(kind);
  }
  return error instanceof Error ? error : new Error(String(error));
}

export async function openSqlFile(): Promise<(SqlFile & { content: string }) | null> {
  const picked = await openSystemDialog({ multiple: false, directory: false, filters: FILTERS });
  if (typeof picked !== "string") return null;
  try {
    const file = await fsReadFile(picked, MAX_SQL_FILE_BYTES);
    return { path: picked, name: baseName(picked), content: file.content };
  } catch (error) {
    throw readError(error);
  }
}

function assertSize(content: string) {
  if (new TextEncoder().encode(content).length > MAX_SQL_FILE_BYTES) throw new SqlFileTooLargeError();
}

export async function writeSqlFile(path: string, content: string): Promise<void> {
  assertSize(content);
  await fsWriteFile(path, content);
}

/** Asks for a path and writes the file; null when the dialog was cancelled. */
export async function saveSqlFileAs(content: string, defaultName: string): Promise<SqlFile | null> {
  assertSize(content);
  const path = await saveSqlFile(content, defaultName);
  return path ? { path, name: baseName(path) } : null;
}
