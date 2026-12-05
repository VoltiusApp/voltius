import type { TFunction } from "i18next";
import { databaseEntries } from "@/components/database/shared/databaseEntries";
import { objectNamesOf, objectTree, objectsLoading, type DbSessionState } from "@/stores/databaseStore";
import { normalizeForSearch } from "@/utils/search";
import { objectKey, schemaObjects, type DbObjectKey, type SchemaObject } from "./schemaObjects";

export interface ObjectMatch {
  key: DbObjectKey;
  object: SchemaObject;
  /** Null: the host's own. */
  database: string | null;
  databaseName: string | null;
  score: number;
}

const EXACT = 3;
const PREFIX = 2;
const WORD_START = 1;
const SUBSTRING = 0;

const isWordChar = (c: string) => /[\p{L}\p{N}]/u.test(c);

/** Camel-case starts are read from `name` only when folding kept its length, so indices still line up. */
function matchRank(name: string, query: string): number | null {
  const folded = normalizeForSearch(name);
  if (folded === query) return EXACT;
  if (folded.startsWith(query)) return PREFIX;
  const aligned = folded.length === name.length;
  let found = false;
  for (let at = folded.indexOf(query, 1); at >= 0; at = folded.indexOf(query, at + 1)) {
    found = true;
    if (!isWordChar(folded[at - 1]) || (aligned && /\p{Ll}/u.test(name[at - 1]) && /\p{Lu}/u.test(name[at]))) return WORD_START;
  }
  return found ? SUBSTRING : null;
}

const isRelation = (o: SchemaObject) => o.kind === "table" || o.kind === "view";

const searchedDatabases = (s: DbSessionState): (string | null)[] =>
  [...new Set([...Object.keys(s.schemas), ...Object.keys(s.objectNames)])].map((key) => key || null);

export function searchObjects(session: DbSessionState, query: string, limit = 50): ObjectMatch[] {
  const needle = normalizeForSearch(query.trim());
  if (!needle) return [];
  const matches: ObjectMatch[] = [];
  for (const database of searchedDatabases(session)) {
    const databaseName = database ?? session.databases?.default ?? null;
    for (const schema of objectTree(session, database)?.schemas ?? []) {
      for (const object of schemaObjects(schema)) {
        const rank = matchRank(object.node.name, needle);
        if (rank === null) continue;
        const score = rank * 2 + (isRelation(object) ? 1 : 0);
        matches.push({ key: objectKey(object, database), object, database, databaseName, score });
      }
    }
  }
  return matches
    .sort((a, b) => b.score - a.score || a.object.node.name.length - b.object.node.name.length)
    .slice(0, limit);
}

export function unsearchedDatabases(session: DbSessionState): (string | null)[] {
  const listed = databaseEntries(session.engine, session.databases)?.map((e) => e.database) ?? [];
  return listed.filter((database) => !objectTree(session, database) && !objectsLoading(session, database));
}

export interface SearchProgress {
  /** 1-based: the database being searched. */
  searching: number;
  count: number;
}

export interface MoreDatabases {
  databases: (string | null)[];
  progress: SearchProgress | null;
  failed: number;
}

const failedSearch = (s: DbSessionState, database: string | null) => !objectTree(s, database) && !!objectNamesOf(s, database)?.error;

export function moreDatabases(session: DbSessionState): MoreDatabases | null {
  if (!databaseEntries(session.engine, session.databases)) return null;
  const batch = session.nameSearch;
  const at = batch.findIndex((database) => objectsLoading(session, database));
  const databases = unsearchedDatabases(session);
  if (at < 0 && databases.length === 0) return null;
  return {
    databases,
    progress: at < 0 ? null : { searching: at + 1, count: batch.length },
    failed: (at < 0 ? batch : batch.slice(0, at)).filter((database) => failedSearch(session, database)).length,
  };
}

export function moreDatabasesText({ databases, progress, failed }: MoreDatabases, t: TFunction): { label: string; failed: string | null } {
  return {
    label: progress
      ? t("omni.database.searching", { done: progress.searching, count: progress.count })
      : t("omni.database.searchMore", { count: databases.length }),
    failed: failed ? t("omni.database.failed", { count: failed }) : null,
  };
}
