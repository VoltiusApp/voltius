// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";
import type { Connection, Folder, Snippet } from "@/types";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  saveTeamVaultObject: vi.fn(async (_t: string, _k: string, _i: unknown) => {}),
  personal: [] as unknown[],
  personalSnippets: [] as unknown[],
  scheduleSync: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/teamObjectPersistence", () => ({
  saveTeamVaultObject: h.saveTeamVaultObject,
  removeTeamVaultObject: vi.fn(async () => {}),
}));
vi.mock("@/services/sync", () => ({ scheduleSync: h.scheduleSync }));
vi.mock("@/services/account", () => ({ isServerMode: async () => false }));
vi.mock("@/services/auditMutations", () => ({ reportAuditMutation: vi.fn() }));

import { clearSortKeys, setSortKeys } from "./sortKeys";
import { useConnectionStore } from "@/stores/connectionStore";
import { useFolderStore } from "@/stores/folderStore";
import { useHistoryStore } from "@/stores/historyStore";
import { useTeamStore } from "@/stores/teamStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { vaultObjectWrites } from "@/services/vaultObjectWrites";
import { storeObjectPorts } from "@/services/vaultObjectStores";

const host = (id: string, over: Partial<Connection> = {}): Connection => ({
  id, name: id, host: `${id}.lan`, port: 22, username: "root", auth_type: "password", tags: [],
  vault_id: "personal", created_at: "t0", updated_at: "t0", clocks: { updated_at: "t0" }, ...over,
} as Connection);

const snippet = (id: string, over: Partial<Snippet> = {}): Snippet => ({
  id, name: id, steps: [], tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
  vault_id: "personal", created_at: "t0", updated_at: "t0", clocks: { updated_at: "t0" }, ...over,
});

const sortKeyCalls = () => h.invoke.mock.calls.filter(([cmd]) => cmd === "vault_set_sort_keys").map(([, args]) => args);
const savedTeam = () => h.saveTeamVaultObject.mock.calls.map(([, , item]) => item as Connection);
const teamHosts = () => useConnectionStore.getState().teamConnections["team-a"];

function seed(personal: Connection[], team: Connection[]) {
  h.personal = personal;
  useConnectionStore.setState({ connections: personal, teamConnections: { "team-a": team } });
}

beforeEach(() => {
  vi.clearAllMocks();
  const lists: Record<string, () => unknown[]> = { connection_list: () => h.personal, snippet_list: () => h.personalSnippets };
  h.invoke.mockImplementation(async (cmd: string) => lists[cmd]?.());
  useTeamStore.setState({ teams: [{ id: "team-a" }] as never });
  useFolderStore.setState({ folders: [], teamFolders: {} });
  useHistoryStore.setState({ past: [], future: [] });
  useSyncPrefsStore.setState({ syncTypes: {}, excludedIds: [] });
});

test("one call sends only the personal entry to Rust and saves the team host with a stamped sort_key clock", async () => {
  seed([host("c1")], [host("t1", { vault_id: "team-a" })]);

  await setSortKeys("connection", [{ id: "c1", sort_key: "V" }, { id: "t1", sort_key: "W" }]);

  expect(sortKeyCalls()).toEqual([{ objectType: "connection", entries: [{ id: "c1", sort_key: "V" }] }]);
  expect(h.saveTeamVaultObject).toHaveBeenCalledTimes(1);
  const [teamId, type, saved] = h.saveTeamVaultObject.mock.calls[0] as [string, string, Connection];
  expect([teamId, type, saved.id, saved.sort_key]).toEqual(["team-a", "connection", "t1", "W"]);
  expect(saved.clocks.sort_key).toBe(saved.updated_at);
  expect(saved.clocks.sort_key).not.toBe("t0");
  expect(teamHosts()[0].sort_key).toBe("W");
});

test("undo restores each previous key, leaving a previously unkeyed object without one", async () => {
  seed([host("c1")], [host("t1", { vault_id: "team-a", sort_key: "a" }), host("t2", { vault_id: "team-a" })]);

  await setSortKeys("connection", [
    { id: "c1", sort_key: "V" }, { id: "t1", sort_key: "W" }, { id: "t2", sort_key: "X" },
  ]);
  expect(teamHosts().map((c) => c.sort_key)).toEqual(["W", "X"]);
  const { past } = useHistoryStore.getState();
  expect(past).toHaveLength(1);
  vi.clearAllMocks();

  await past[0].undo();

  expect(sortKeyCalls()).toEqual([{ objectType: "connection", entries: [{ id: "c1", sort_key: null }] }]);
  expect(savedTeam().map((c) => [c.id, c.sort_key])).toEqual([["t1", "a"], ["t2", undefined]]);
  expect(teamHosts().map((c) => c.sort_key)).toEqual(["a", undefined]);
  expect(useHistoryStore.getState().past).toHaveLength(1);
});

test("history: false pushes no undo entry", async () => {
  seed([], [host("t1", { vault_id: "team-a" })]);
  await setSortKeys("connection", [{ id: "t1", sort_key: "V" }], { history: false });
  expect(useHistoryStore.getState().past).toHaveLength(0);
});

test("clearSortKeys on ids with no stored key makes no call", async () => {
  seed([host("c1")], [host("t1", { vault_id: "team-a" })]);
  await clearSortKeys("connection", ["c1", "t1", "missing"]);
  expect(h.invoke).not.toHaveBeenCalled();
  expect(h.saveTeamVaultObject).not.toHaveBeenCalled();
});

test("moving a keyed personal host into a folder clears its key", async () => {
  seed([host("c1", { sort_key: "V" })], []);

  await useFolderStore.getState().moveObjectsToFolder(["c1"], "connection", "f1");

  const commands = h.invoke.mock.calls.map(([cmd]) => cmd);
  expect(commands.indexOf("folder_move_objects")).toBeLessThan(commands.indexOf("vault_set_sort_keys"));
  expect(sortKeyCalls()).toEqual([{ objectType: "connection", entries: [{ id: "c1", sort_key: null }] }]);
});

test("moving a keyed team host files it and clears its key in the team map", async () => {
  seed([], [host("t1", { vault_id: "team-a", sort_key: "V" }), host("t2", { vault_id: "team-a" })]);

  await useFolderStore.getState().moveObjectsToFolder(["t1"], "connection", "f1");

  expect(savedTeam().map((c) => [c.id, c.folder_id, c.sort_key])).toEqual([["t1", "f1", "V"], ["t1", "f1", undefined]]);
  expect(teamHosts().map((c) => [c.id, c.folder_id, c.sort_key])).toEqual([["t1", "f1", undefined], ["t2", undefined, undefined]]);
  expect(h.invoke).not.toHaveBeenCalled();
});

test("undoing a refile of a keyed team host puts it back in its folder with its key", async () => {
  seed([], [host("t1", { vault_id: "team-a", folder_id: "f0", sort_key: "V" })]);

  await useFolderStore.getState().moveObjectsToFolder(["t1"], "connection", "f1");
  expect(teamHosts().map((c) => [c.folder_id, c.sort_key])).toEqual([["f1", undefined]]);
  await useHistoryStore.getState().undo();

  expect(teamHosts().map((c) => [c.folder_id, c.sort_key])).toEqual([["f0", "V"]]);
  expect(useHistoryStore.getState().future).toHaveLength(1);
});

test("undoing a keyed team folder move restores its parent and its key", async () => {
  const folder: Folder = {
    id: "g1", name: "g1", object_type: "connection", vault_id: "team-a", parent_folder_id: "p0", sort_key: "W",
    created_at: "t0", updated_at: "t0", clocks: { updated_at: "t0" },
  };
  useFolderStore.setState({ teamFolders: { "team-a": [folder] } });

  await useFolderStore.getState().moveFolder("g1", "p1");
  await useHistoryStore.getState().undo();

  const [restored] = useFolderStore.getState().teamFolders["team-a"];
  expect([restored.parent_folder_id, restored.sort_key]).toEqual(["p0", "W"]);
});

test("a personal key change schedules no sync when its type is excluded from sync", async () => {
  seed([host("c1")], []);
  useSyncPrefsStore.setState({ syncTypes: { connection: false } });
  await setSortKeys("connection", [{ id: "c1", sort_key: "V" }]);
  expect(sortKeyCalls()).toHaveLength(1);
  expect(h.scheduleSync).not.toHaveBeenCalled();
});

test("a cut-paste of keyed snippets into another folder refiles them and clears their keys", async () => {
  const personal = snippet("p1", { sort_key: "V" });
  h.personalSnippets = [personal];
  useSnippetStore.setState({ snippets: [personal], teamSnippets: { "team-a": [snippet("t1", { vault_id: "team-a", sort_key: "W" })] } });

  await vaultObjectWrites(storeObjectPorts).moveWithinVault("snippet", [personal, snippet("t1", { vault_id: "team-a" })], "f2");

  const commands = h.invoke.mock.calls.map(([cmd]) => cmd);
  expect(commands.indexOf("snippet_update")).toBeLessThan(commands.indexOf("vault_set_sort_keys"));
  expect(h.invoke).toHaveBeenCalledWith("snippet_update", { id: "p1", data: expect.objectContaining({ folder_id: "f2" }) });
  expect(sortKeyCalls()).toEqual([{ objectType: "snippet", entries: [{ id: "p1", sort_key: null }] }]);
  const t1 = useSnippetStore.getState().teamSnippets["team-a"][0];
  expect([t1.folder_id, t1.sort_key]).toEqual(["f2", undefined]);
});
