import { invoke } from "@/lib/invoke";
import type { PgpassFile } from "@/lib/database/pgpass";

export function dbPgpassEntries(): Promise<PgpassFile> {
  return invoke("db_pgpass_entries");
}

export function dbPgpassPassword(index: number): Promise<string | null> {
  return invoke("db_pgpass_password", { index });
}
