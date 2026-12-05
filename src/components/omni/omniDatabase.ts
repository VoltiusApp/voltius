import type { TFunction } from "i18next";
import type { Snippet } from "@/types";
import type { DbSessionState } from "@/stores/databaseStore";
import type { DbHostObjects } from "@/stores/databaseWorkbenchStore";
import { moreDatabases, searchObjects, type MoreDatabases } from "@/lib/database/objectSearch";
import { foundObject, savedObject, savedObjectText, type SavedObject } from "@/lib/database/savedObjects";
import { sameObject, type DbObjectKey } from "@/lib/database/schemaObjects";
import { savedQueriesFor, savedQueryFields } from "@/lib/database/savedQueries";
import { searchMatcher } from "@/utils/search";

export const DATABASE_ITEM_LIMIT = 8;

export type DatabaseOmniItem =
  | { kind: "db-object"; saved: SavedObject; detail: string; mark: "pinned" | "recent" | null }
  | { kind: "db-query"; query: Snippet }
  | ({ kind: "db-search-more" } & MoreDatabases);

export interface DatabaseOmniInput {
  query: string;
  objects: DbHostObjects;
  snippets: readonly Snippet[];
}

export function databaseOmniItems(session: DbSessionState, { query, objects, snippets }: DatabaseOmniInput, t: TFunction): DatabaseOmniItem[] {
  const among = (keys: readonly DbObjectKey[]) => (key: DbObjectKey) => keys.some((k) => sameObject(k, key));
  const pinned = among(objects.pinned);
  const recent = among(objects.recent);
  const row = (saved: SavedObject): DatabaseOmniItem => ({
    kind: "db-object",
    saved,
    detail: savedObjectText(session, saved, t).line,
    mark: pinned(saved.key) ? "pinned" : recent(saved.key) ? "recent" : null,
  });

  if (!query.trim()) {
    return [...objects.pinned, ...objects.recent.filter((key) => !pinned(key))]
      .slice(0, DATABASE_ITEM_LIMIT)
      .map((key) => row(savedObject(session, key)));
  }

  const match = searchMatcher(query);
  const more = moreDatabases(session);
  return [
    ...searchObjects(session, query, DATABASE_ITEM_LIMIT).map(({ key, object }) => row(foundObject(key, object))),
    ...savedQueriesFor(snippets, session.hostId)
      .filter((s) => match(...savedQueryFields(s)))
      .slice(0, DATABASE_ITEM_LIMIT)
      .map((s): DatabaseOmniItem => ({ kind: "db-query", query: s })),
    ...(more ? [{ kind: "db-search-more" as const, ...more }] : []),
  ];
}
