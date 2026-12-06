// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ teamIds: new Set<string>() }));
vi.mock("@/services/teamConnectionIds", () => ({ isTeamConnection: (id: string) => h.teamIds.has(id) }));

import { MAX_STORED_TEXT, TRUNCATED_MARK } from "@/lib/database/history";
import { NO_FILTER } from "@/lib/database/filters";
import type { DbObjectKey } from "@/lib/database/schemaObjects";
import {
  MAX_PINNED_OBJECTS, MAX_RECENT_OBJECTS, mergeDrafts, useDatabaseWorkbenchStore, type DbHostDrafts, type DbTabDraft,
} from "./databaseWorkbenchStore";
import { useToggleSettingsStore } from "./toggleSettingsStore";

const draft = (id: string, text = `SELECT ${id}`, savedQueryId: string | null = null): DbTabDraft =>
  ({ id, name: id, text, rowLimit: 1000, savedQueryId, table: null, view: "data", database: null, sort: null, filter: NO_FILTER, tool: null });
const drafts = (...tabs: DbTabDraft[]): DbHostDrafts => ({ tabs, activeTabId: tabs[0]?.id ?? "" });
const onDisk = () => JSON.parse(localStorage.getItem("voltius-database-workbench") ?? "{}").state ?? {};
const store = () => useDatabaseWorkbenchStore.getState();
const key = (name: string, over: Partial<DbObjectKey> = {}): DbObjectKey =>
  ({ database: null, schema: "public", kind: "table", name, arguments: null, table: null, ...over });
const names = (keys: DbObjectKey[] | undefined) => keys?.map((k) => k.name);

beforeEach(() => {
  localStorage.clear();
  h.teamIds = new Set();
  useToggleSettingsStore.setState({ values: {} });
  useDatabaseWorkbenchStore.setState({ drafts: {}, history: [], objects: {} });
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

describe("pinned and recent objects", () => {
  it("keep the newest recent first, once each, at most eight", () => {
    for (let n = 0; n < MAX_RECENT_OBJECTS + 2; n++) store().recordRecent("own-host", key(`t${n}`));
    store().recordRecent("own-host", key("t5"));
    const recent = names(store().objects["own-host"].recent);
    expect(recent).toEqual(["t5", "t9", "t8", "t7", "t6", "t4", "t3", "t2"]);
  });

  it("tell objects apart by database, kind, overload and trigger table", () => {
    store().recordRecent("own-host", key("f", { kind: "routine", arguments: "a integer" }));
    store().recordRecent("own-host", key("f", { kind: "routine", arguments: "a text" }));
    store().recordRecent("own-host", key("f", { kind: "routine", arguments: "a text", database: "billing" }));
    store().recordRecent("own-host", key("trg", { kind: "trigger", table: "orders" }));
    store().recordRecent("own-host", key("trg", { kind: "trigger", table: "users" }));
    expect(store().objects["own-host"].recent).toHaveLength(5);
  });

  it("record no recent while command history is off, but still pin", () => {
    useToggleSettingsStore.setState({ values: { "command-history": false } });
    store().recordRecent("own-host", key("orders"));
    store().togglePin("own-host", key("orders"));
    expect(store().objects["own-host"].recent).toEqual([]);
    expect(names(store().objects["own-host"].pinned)).toEqual(["orders"]);
    expect(onDisk().objects["own-host"].pinned).toHaveLength(1);
  });

  it("pin in order, unpin on a second toggle, and stop at the cap", () => {
    store().togglePin("own-host", key("a"));
    store().togglePin("own-host", key("b"));
    store().togglePin("own-host", key("a"));
    store().togglePin("own-host", key("c"));
    expect(names(store().objects["own-host"].pinned)).toEqual(["b", "c"]);
    for (let n = 0; n < MAX_PINNED_OBJECTS; n++) store().togglePin("own-host", key(`p${n}`));
    expect(store().objects["own-host"].pinned).toHaveLength(MAX_PINNED_OBJECTS);
    expect(names(store().objects["own-host"].pinned)?.slice(0, 3)).toEqual(["b", "c", "p0"]);
  });

  it("are never written to disk for a team host, only kept in memory", () => {
    h.teamIds.add("team-host");
    store().togglePin("team-host", key("secret_table"));
    store().recordRecent("team-host", key("secret_table"));
    store().recordRecent("own-host", key("orders"));
    expect(store().objects["team-host"]).toMatchObject({ team: true, pinned: [key("secret_table")], recent: [key("secret_table")] });
    expect(Object.keys(onDisk().objects)).toEqual(["own-host"]);
    expect(localStorage.getItem("voltius-database-workbench")).not.toContain("secret_table");
  });

  it("lose their recent list, not their pins, when the host's history is cleared", () => {
    store().togglePin("own-host", key("orders"));
    store().recordRecent("own-host", key("orders"));
    store().recordRecent("other", key("users"));
    store().clearHistory("own-host");
    expect(store().objects["own-host"]).toEqual({ pinned: [key("orders")], recent: [] });
    expect(names(store().objects["other"].recent)).toEqual(["users"]);
    expect(onDisk().objects["own-host"]).toEqual({ pinned: [key("orders")], recent: [] });
  });
});
