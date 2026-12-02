import { describe, expect, it } from "vitest";
import type { Snippet } from "@/types";
import { isSavedQuery, portableScope, savedQueriesFor, savedQueryForm, savedQuerySql, withoutSavedQueries } from "./savedQueries";

const snippet = (id: string, over: Partial<Snippet> = {}): Snippet => ({
  id, name: id, steps: [{ kind: "script", content: `SELECT '${id}'` }], tags: [], favorite: false,
  only_for_connection_tags: [], only_for_distros: [], created_at: "", updated_at: "", vault_id: "personal", clocks: {}, ...over,
});

describe("saved queries", () => {
  const list = [
    snippet("deploy"),
    snippet("zeta", { database: { connection_id: "h1" } }),
    snippet("alpha", { database: {} }),
    snippet("other", { database: { connection_id: "h2" } }),
    snippet("gone", { database: {}, deleted_at: "2026-01-01" }),
  ];

  it("are snippets with a database scope, kept out of the terminal's snippets", () => {
    expect(list.filter(isSavedQuery).map((s) => s.id)).toEqual(["zeta", "alpha", "other", "gone"]);
    expect(withoutSavedQueries(list).map((s) => s.id)).toEqual(["deploy"]);
  });

  it("offers a host its own queries and the global ones, by name", () => {
    expect(savedQueriesFor(list, "h1").map((s) => s.id)).toEqual(["alpha", "zeta"]);
    expect(savedQueriesFor(list, null).map((s) => s.id)).toEqual(["alpha"]);
  });

  it("maps a query to snippet form data and back", () => {
    const form = savedQueryForm({ name: "Top", sql: "SELECT 1;\nSELECT 2;", hostId: "h1", vaultId: "team-1" });
    expect(form).toMatchObject({ name: "Top", database: { connection_id: "h1" }, vault_id: "team-1", steps: [{ kind: "script", content: "SELECT 1;\nSELECT 2;" }] });
    expect(savedQuerySql(form)).toBe("SELECT 1;\nSELECT 2;");
    expect(savedQueryForm({ name: "All", sql: "SELECT 1", hostId: null }).database).toEqual({});
  });

  it("drops the local host id when a query leaves the machine", () => {
    expect(portableScope(list[1])).toEqual({});
    expect(portableScope(list[0])).toBeUndefined();
  });
});
