import type { Snippet, SnippetDatabaseScope, SnippetFormData, SnippetStep } from "@/types";

export const isSavedQuery = (s: Pick<Snippet, "database">): boolean => !!s.database;

/** Snippets a terminal can run: saved queries are SQL for the database workspace. */
export const withoutSavedQueries = <T extends Pick<Snippet, "database">>(snippets: readonly T[]): T[] => snippets.filter((s) => !isSavedQuery(s));

export const sqlSteps = (sql: string): SnippetStep[] => [{ kind: "script", content: sql }];

export const savedQuerySql = (s: Pick<Snippet, "steps">): string =>
  s.steps.flatMap((step) => (step.kind === "script" ? [step.content] : [])).join("\n");

export const isGlobalQuery = (s: Pick<Snippet, "database">): boolean => !s.database?.connection_id;

/** The host's saved queries and the global ones, live, by name. */
export function savedQueriesFor(snippets: readonly Snippet[], hostId: string | null): Snippet[] {
  return snippets
    .filter((s) => !s.deleted_at && isSavedQuery(s) && (isGlobalQuery(s) || s.database?.connection_id === hostId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function savedQueryForm(
  { name, sql, hostId, vaultId, description }: { name: string; sql: string; hostId: string | null; vaultId?: string; description?: string },
): SnippetFormData {
  return {
    name,
    steps: sqlSteps(sql),
    description,
    database: hostId ? { connection_id: hostId } : {},
    tags: [],
    favorite: false,
    only_for_connection_tags: [],
    only_for_distros: [],
    vault_id: vaultId,
  };
}

/** A host id is local to one machine: exported or shared, a saved query applies to every host. */
export const portableScope = (s: Pick<Snippet, "database">): SnippetDatabaseScope | undefined => (s.database ? {} : undefined);
