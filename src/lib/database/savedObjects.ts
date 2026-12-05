import type { TFunction } from "i18next";
import { databaseEntries } from "@/components/database/shared/databaseEntries";
import { objectNamesOf, objectTree, objectsLoading, type DbSessionState } from "@/stores/databaseStore";
import { describeError } from "@/services/backendErrors";
import { findObject, objectDetail, type DbObjectKey, type SchemaObject } from "./schemaObjects";

/** A pinned or recent object; `object` stands in from the key alone unless `found`. */
export interface SavedObject {
  key: DbObjectKey;
  object: SchemaObject;
  state: "found" | "missing" | "unloaded" | "loading" | "failed";
  /** Why its database's object names couldn't load, when `failed`. */
  error: Error | null;
}

function keyObject({ schema, kind, name, arguments: args, table }: DbObjectKey): SchemaObject {
  switch (kind) {
    case "table":
    case "view": return { kind, schema, node: { name, kind, columns: [], rows: null } };
    case "routine": return { kind, schema, node: { name, kind: "function", arguments: args, returns: null } };
    case "trigger": return { kind, schema, node: { name, table: table ?? "", timing: "" } };
    case "sequence": return { kind, schema, node: { name, type_name: null } };
  }
}

const listed = (s: DbSessionState | undefined, database: string | null) =>
  database === null || !s?.databases?.complete || s.databases.names.includes(database);

export const foundObject = (key: DbObjectKey, object: SchemaObject): SavedObject => ({ key, object, state: "found", error: null });

export function savedObject(session: DbSessionState | undefined, key: DbObjectKey): SavedObject {
  const stand = (state: SavedObject["state"], error: Error | null = null): SavedObject => ({ key, object: keyObject(key), state, error });
  if (!session) return stand("unloaded");
  if (!listed(session, key.database)) return stand("missing");
  const tree = objectTree(session, key.database);
  const found = findObject(tree, key);
  if (found) return foundObject(key, found);
  if (tree) return stand("missing");
  if (objectsLoading(session, key.database)) return stand("loading");
  const error = objectNamesOf(session, key.database)?.error;
  return error ? stand("failed", error) : stand("unloaded");
}

/** Where an object sits: its database's name only when the host lists several, and only when it differs from the schema's. */
export function objectPlace(session: DbSessionState | undefined, { database, schema }: Pick<DbObjectKey, "database" | "schema">): string {
  const name = session && databaseEntries(session.engine, session.databases) ? database ?? session.databases?.default ?? null : null;
  return name && name !== schema ? `${name} · ${schema}` : schema;
}

export function savedObjectText(
  session: DbSessionState | undefined, saved: SavedObject, t: TFunction,
): { note: string | null; place: string; line: string } {
  const note = saved.state === "missing" ? t("database.workspace.explorer.notFound") : saved.error ? describeError(saved.error, t) : null;
  const place = objectPlace(session, saved.key);
  return { note, place, line: [place, note ?? objectDetail(saved.object)].filter(Boolean).join(" · ") };
}
