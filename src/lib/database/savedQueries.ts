import type { Snippet, SnippetDatabaseScope, SnippetFormData, SnippetStep } from "@/types";

export const isSavedQuery = (s: Pick<Snippet, "database">): boolean => !!s.database;

/** Snippets a terminal can run: saved queries are SQL for the database workspace. */
export const withoutSavedQueries = <T extends Pick<Snippet, "database">>(snippets: readonly T[]): T[] => snippets.filter((s) => !isSavedQuery(s));

export const sqlSteps = (sql: string): SnippetStep[] => [{ kind: "script", content: sql }];

export const savedQuerySql = (s: Pick<Snippet, "steps">): string =>
  s.steps.flatMap((step) => (step.kind === "script" ? [step.content] : [])).join("\n");

export const savedQuerySummary = (s: Pick<Snippet, "description" | "steps">): string => s.description || savedQuerySql(s);

export const savedQueryFields = (s: Pick<Snippet, "name" | "description" | "steps">) => [s.name, s.description, savedQuerySql(s)];

export const isGlobalQuery = (s: Pick<Snippet, "database">): boolean => !s.database?.connection_id;

export const savedQueryIcon = (s: Pick<Snippet, "database">): string => (isGlobalQuery(s) ? "lucide:globe" : "lucide:bookmark");

/** The host's saved queries and the global ones, live, by name. */
export function savedQueriesFor(snippets: readonly Snippet[], hostId: string | null): Snippet[] {
  return snippets
    .filter((s) => !s.deleted_at && isSavedQuery(s) && (isGlobalQuery(s) || s.database?.connection_id === hostId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What the save form edits: a saved query's name, description and which hosts offer it. */
export interface SavedQueryDetails { name: string; description: string; global: boolean }

export const savedQueryDetails = (s: Pick<Snippet, "name" | "description" | "database">): SavedQueryDetails =>
  ({ name: s.name, description: s.description ?? "", global: isGlobalQuery(s) });

export const hostScope = (hostId: string, database: string | null): SnippetDatabaseScope =>
  ({ connection_id: hostId, ...(database === null ? {} : { database }) });

export const detailsChange = (
  d: SavedQueryDetails, hostId: string | null, database: string | null,
): Pick<SnippetFormData, "name" | "description" | "database"> => ({
  name: d.name.trim(),
  description: d.description.trim() || undefined,
  database: d.global || !hostId ? {} : hostScope(hostId, database),
});

/** A host's query moved onto `database`; a global one keeps its scope. */
export const scopeOnDatabase = (s: Pick<Snippet, "database">, database: string | null): SnippetDatabaseScope | undefined =>
  s.database?.connection_id ? hostScope(s.database.connection_id, database) : s.database;

/** The database a saved query opens on: undefined for a global one, which opens on the active tab's. */
export const savedQueryDatabase = (s: Pick<Snippet, "database">): string | null | undefined =>
  isGlobalQuery(s) ? undefined : s.database?.database ?? null;

/** Edited details keep a host's query on its own database; a global one made the host's takes the tab's. */
export const editedDetails = (s: Pick<Snippet, "database">, d: SavedQueryDetails, hostId: string | null, tabDatabase: string | null) => {
  const own = savedQueryDatabase(s);
  return detailsChange(d, hostId, own === undefined ? tabDatabase : own);
};

export function savedQueryForm(
  { details, sql, hostId, database, vaultId }:
  { details: SavedQueryDetails; sql: string; hostId: string | null; database: string | null; vaultId?: string },
): SnippetFormData {
  return {
    ...detailsChange(details, hostId, database),
    steps: sqlSteps(sql),
    tags: [],
    favorite: false,
    only_for_connection_tags: [],
    only_for_distros: [],
    vault_id: vaultId,
  };
}

/** Why the tab's SQL cannot be saved: nothing written, or neither it nor its database changed since the saved query it came from. */
export const saveBlock = (sql: string, database: string | null, linked?: Pick<Snippet, "steps" | "database">): "empty" | "unchanged" | null =>
  !sql.trim() ? "empty"
  : linked && savedQuerySql(linked) === sql && (savedQueryDatabase(linked) ?? database) === database ? "unchanged" : null;

/** A host id is local to one machine: exported or shared, a saved query applies to every host. */
export const portableScope = (s: Pick<Snippet, "database">): SnippetDatabaseScope | undefined => (s.database ? {} : undefined);
