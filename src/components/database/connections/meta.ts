// Saved-profile metadata (environment, color, read-only, folder, tags). The
// backend owns validation and defaults; `metaOf` only guards against partial
// data so the library never crashes on an unexpected row. Pure: type imports only.
import type { ConnectionDetails, ConnectionMeta, SavedConnection } from "@/lib/database/profiles";
import type { Environment } from "@/lib/database/types";

export type LibraryMeta = ConnectionMeta;

export const EMPTY_META: LibraryMeta = {
  environment: "",
  color: "",
  readOnly: false,
  folder: "",
  tags: [],
};

const ENVIRONMENTS = new Set<Environment>(["", "production", "staging", "development", "test"]);

export function metaOf(row: Pick<SavedConnection, "meta">): LibraryMeta {
  const meta: Partial<LibraryMeta> = row.meta ?? {};
  return {
    environment: ENVIRONMENTS.has(meta.environment as Environment) ? (meta.environment as Environment) : "",
    color: typeof meta.color === "string" ? meta.color : "",
    readOnly: meta.readOnly === true,
    folder: typeof meta.folder === "string" ? meta.folder.trim() : "",
    tags: Array.isArray(meta.tags) ? meta.tags.filter((t) => typeof t === "string") : [],
  };
}

export function hasClientKey(row: Pick<SavedConnection, "hasClientKey">): boolean {
  return row.hasClientKey === true;
}

/** Stable key of a saved row across scopes. */
export function databaseKey(row: Pick<SavedConnection, "scope" | "id">): string {
  return JSON.stringify([row.scope, row.id]);
}

/** Details as the library saves them: metadata is always sent. */
export type DetailsWithMeta = ConnectionDetails & { meta: LibraryMeta };
