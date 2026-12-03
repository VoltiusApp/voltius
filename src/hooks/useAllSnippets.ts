import { useMemo } from "react";
import { useShallow } from "zustand/shallow";
import { useSnippetStore } from "@/stores/snippetStore";
import { useTeamStore } from "@/stores/teamStore";
import { mergeSnippets } from "@/services/import-export/storeAccess";
import { withoutSavedQueries } from "@/lib/database/savedQueries";
import type { Snippet } from "@/types";

export function useAllSnippets(): Snippet[] {
  const personal = useSnippetStore((s) => s.snippets);
  const teamMap = useSnippetStore((s) => s.teamSnippets);
  const teamIds = useTeamStore(useShallow((s) => s.teams.map((t) => t.id)));
  return useMemo(() => mergeSnippets(personal, teamMap, teamIds), [personal, teamMap, teamIds]);
}

/** Snippets a terminal can run, saved queries left out; `personal` limits them to the account's own store. */
export function useRunnableSnippets(scope: "all" | "personal" = "all"): Snippet[] {
  const all = useAllSnippets();
  const personal = useSnippetStore((s) => s.snippets);
  const source = scope === "personal" ? personal : all;
  return useMemo(() => withoutSavedQueries(source), [source]);
}
