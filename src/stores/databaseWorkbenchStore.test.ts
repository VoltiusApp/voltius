// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ teamIds: new Set<string>() }));
vi.mock("@/services/teamConnectionIds", () => ({ isTeamConnection: (id: string) => h.teamIds.has(id) }));

import { MAX_STORED_TEXT, TRUNCATED_MARK } from "@/lib/database/history";
import { NO_FILTER } from "@/lib/database/filters";
import { mergeDrafts, useDatabaseWorkbenchStore, type DbHostDrafts, type DbTabDraft } from "./databaseWorkbenchStore";
import { useToggleSettingsStore } from "./toggleSettingsStore";

const draft = (id: string, text = `SELECT ${id}`, savedQueryId: string | null = null): DbTabDraft =>
  ({ id, name: id, text, rowLimit: 1000, savedQueryId, table: null, view: "data", database: null, sort: null, filter: NO_FILTER });
const drafts = (...tabs: DbTabDraft[]): DbHostDrafts => ({ tabs, activeTabId: tabs[0]?.id ?? "" });
const onDisk = () => JSON.parse(localStorage.getItem("voltius-database-workbench") ?? "{}").state ?? {};
const store = () => useDatabaseWorkbenchStore.getState();

beforeEach(() => {
  localStorage.clear();
  h.teamIds = new Set();
  useToggleSettingsStore.setState({ values: {} });
  useDatabaseWorkbenchStore.setState({ drafts: {}, history: [] });
});

describe("tab drafts", () => {
  it("fold one session's tabs in without touching another session's", () => {
    const stored = drafts(draft("a1"), draft("b1"), draft("a2"));
    const merged = mergeDrafts(stored, drafts(draft("a1", "edited"), draft("a3")), new Set(["a1", "a2", "a3"]));
    expect(merged.tabs.map((t) => [t.id, t.text])).toEqual([["a1", "edited"], ["b1", "SELECT b1"], ["a3", "SELECT a3"]]);
  });

  it("are never written to disk for a team host, only kept in memory", () => {
    h.teamIds.add("team-host");
    store().saveDrafts("team-host", drafts(draft("t1", "SELECT secret")), new Set(["t1"]));
    store().saveDrafts("own-host", drafts(draft("o1")), new Set(["o1"]));
    expect(store().drafts["team-host"].tabs).toHaveLength(1);
    expect(Object.keys(onDisk().drafts)).toEqual(["own-host"]);
    expect(localStorage.getItem("voltius-database-workbench")).not.toContain("secret");
  });

  it("are not written to disk while command history is off", () => {
    useToggleSettingsStore.setState({ values: { "command-history": false } });
    store().saveDrafts("own-host", drafts(draft("o1")), new Set(["o1"]));
    expect(store().drafts["own-host"]).toBeDefined();
    expect(onDisk().drafts).toEqual({});
  });

  it("leave a tab over the size cap off disk and its text whole in memory", () => {
    const big = "x".repeat(MAX_STORED_TEXT + 1);
    store().saveDrafts("own-host", drafts(draft("big", big), draft("small")), new Set(["big", "small"]));
    expect(store().drafts["own-host"].tabs[0].text).toBe(big);
    expect(onDisk().drafts["own-host"].tabs.map((t: DbTabDraft) => t.id)).toEqual(["small"]);
  });

  it("go with the host's history when it is cleared", () => {
    store().saveDrafts("own-host", drafts(draft("o1")), new Set(["o1"]));
    store().saveDrafts("other", drafts(draft("x1")), new Set(["x1"]));
    store().record({ hostId: "own-host", sql: "SELECT 1", rows: 1, durationMs: 1 });
    store().clearHistory("own-host");
    expect(Object.keys(store().drafts)).toEqual(["other"]);
    expect(store().history).toEqual([]);
    expect(Object.keys(onDisk().drafts)).toEqual(["other"]);
  });
});

describe("history", () => {
  it("truncates an entry's SQL past the size cap, marked as such", () => {
    store().record({ hostId: "own-host", sql: "y".repeat(MAX_STORED_TEXT + 10), rows: 1, durationMs: 1 });
    const { sql } = store().history[0];
    expect(sql).toBe("y".repeat(MAX_STORED_TEXT) + TRUNCATED_MARK);
  });
});
