// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { renderHook } from "@testing-library/react";
import { useRunnableSnippets } from "@/hooks/useAllSnippets";
import { useVaultContents } from "@/hooks/useVaultContents";
import { useSnippetStore } from "@/stores/snippetStore";
import { useTeamStore } from "@/stores/teamStore";
import { makeTeam } from "@/test/team";
import type { Snippet } from "@/types";

const snippet = (id: string, vault_id: string, extra: Partial<Snippet> = {}): Snippet => ({
  id, name: id, steps: [{ kind: "script", content: "ls" }], tags: [], favorite: false,
  only_for_connection_tags: [], only_for_distros: [], created_at: "", updated_at: "", vault_id, clocks: {}, ...extra,
});
const ids = (list: Snippet[]) => list.map((s) => s.id).sort();

beforeEach(() => {
  useTeamStore.setState({ teams: [makeTeam("team-1")] });
  useSnippetStore.setState({
    snippets: [snippet("mine", "personal"), snippet("my-query", "personal", { database: {} })],
    teamSnippets: { "team-1": [snippet("shared", "team-1"), snippet("team-query", "team-1", { database: { connection_id: "c1" } })] },
  });
});

test("runnable_snippets_leave_saved_queries_out_in_either_scope", () => {
  expect(ids(renderHook(() => useRunnableSnippets()).result.current)).toEqual(["mine", "shared"]);
  expect(ids(renderHook(() => useRunnableSnippets("personal")).result.current)).toEqual(["mine"]);
});

test("vault_counts_leave_saved_queries_out_like_the_snippets_page", () => {
  const count = renderHook(() => useVaultContents()).result.current.find((c) => c.key === "snippets")!.count;
  expect(count).toBe(2);
});
