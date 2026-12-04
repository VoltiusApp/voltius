import { describe, expect, it } from "vitest";
import type { Snippet } from "@/types";
import {
  detailsChange, editedDetails, isSavedQuery, portableScope, saveBlock, savedQueriesFor, savedQueryDatabase, savedQueryDetails, savedQueryForm, savedQuerySql,
  withoutSavedQueries,
} from "./savedQueries";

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
    const details = { name: " Top ", description: "", global: false };
    const form = savedQueryForm({ details, sql: "SELECT 1;\nSELECT 2;", hostId: "h1", database: null, vaultId: "team-1" });
    expect(form).toMatchObject({ name: "Top", description: undefined, database: { connection_id: "h1" }, vault_id: "team-1", steps: [{ kind: "script", content: "SELECT 1;\nSELECT 2;" }] });
    expect(savedQuerySql(form)).toBe("SELECT 1;\nSELECT 2;");
    expect(savedQueryForm({ details: { ...details, global: true }, sql: "SELECT 1", hostId: "h1", database: "billing" }).database).toEqual({});
    expect(savedQueryForm({ details, sql: "SELECT 1", hostId: null, database: "billing" }).database).toEqual({});
  });

  it("round-trips the save form's details through a saved query", () => {
    const local = snippet("zeta", { description: "Big spenders", database: { connection_id: "h1" } });
    expect(savedQueryDetails(local)).toEqual({ name: "zeta", description: "Big spenders", global: false });
    expect(savedQueryDetails(list[2])).toEqual({ name: "alpha", description: "", global: true });
    expect(detailsChange({ name: "  Renamed ", description: "  Why  ", global: true }, "h1", null)).toEqual({ name: "Renamed", description: "Why", database: {} });
    expect(detailsChange({ name: "x", description: "   ", global: false }, "h1", null)).toEqual({ name: "x", description: undefined, database: { connection_id: "h1" } });
  });

  it("blocks saving an empty tab, and a linked tab whose SQL matches its saved query", () => {
    const linked = snippet("q", { steps: [{ kind: "script", content: "SELECT 1" }] });
    expect(saveBlock("  \n", null, undefined)).toBe("empty");
    expect(saveBlock("SELECT 1", null, linked)).toBe("unchanged");
    expect(saveBlock("SELECT 2", null, linked)).toBeNull();
    expect(saveBlock("SELECT 1", null, undefined)).toBeNull();
    expect(saveBlock("SELECT 1", "billing", linked)).toBe("unchanged");
    const onHost = { ...linked, database: { connection_id: "h1", database: "billing" } };
    expect(saveBlock("SELECT 1", "billing", onHost)).toBe("unchanged");
    expect(saveBlock("SELECT 1", null, onHost)).toBeNull();
  });

  it("drops the local host id when a query leaves the machine", () => {
    expect(portableScope(list[1])).toEqual({});
    expect(portableScope(list[0])).toBeUndefined();
    expect(portableScope(snippet("q", { database: { connection_id: "h1", database: "billing" } }))).toEqual({});
  });

  it("a host-scoped saved query remembers and opens on its database", () => {
    const details = { name: "q", description: "", global: false };
    expect(detailsChange(details, "h1", "billing").database).toEqual({ connection_id: "h1", database: "billing" });
    expect(detailsChange({ ...details, global: true }, "h1", "billing").database).toEqual({});
    expect(savedQueryDatabase(snippet("q", { database: { connection_id: "h1", database: "billing" } }))).toBe("billing");
    expect(savedQueryDatabase(snippet("q", { database: { connection_id: "h1" } }))).toBeNull();
    expect(savedQueryDatabase(snippet("q", { database: {} }))).toBeUndefined();
  });

  it("editing a host's saved query keeps its database; making a global one the host's takes the tab's", () => {
    const details = { name: "q", description: "", global: false };
    const onBilling = snippet("q", { database: { connection_id: "h1", database: "billing" } });
    expect(editedDetails(onBilling, details, "h1", "hr").database).toEqual({ connection_id: "h1", database: "billing" });
    expect(editedDetails(snippet("q", { database: { connection_id: "h1" } }), details, "h1", "hr").database).toEqual({ connection_id: "h1" });
    expect(editedDetails(snippet("q", { database: {} }), details, "h1", "hr").database).toEqual({ connection_id: "h1", database: "hr" });
  });
});
