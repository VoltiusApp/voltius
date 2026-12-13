// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";
import type { Connection } from "@/types";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  saveTeamVaultObject: vi.fn(async (_t: string, _k: string, _i: unknown) => {}),
  personal: [] as unknown[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/teamObjectPersistence", () => ({
  saveTeamVaultObject: h.saveTeamVaultObject,
  removeTeamVaultObject: vi.fn(async () => {}),
}));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));
vi.mock("@/services/account", () => ({ isServerMode: async () => false }));
vi.mock("@/services/auditMutations", () => ({ reportAuditMutation: vi.fn() }));

import { clearSortKeys, setSortKeys } from "./sortKeys";
import { useConnectionStore } from "@/stores/connectionStore";
import { useFolderStore } from "@/stores/folderStore";
import { useHistoryStore } from "@/stores/historyStore";
import { useTeamStore } from "@/stores/teamStore";

const host = (id: string, over: Partial<Connection> = {}): Connection => ({
  id, name: id, host: `${id}.lan`, port: 22, username: "root", auth_type: "password", tags: [],
  vault_id: "personal", created_at: "t0", updated_at: "t0", clocks: { updated_at: "t0" }, ...over,
} as Connection);

const sortKeyCalls = () => h.invoke.mock.calls.filter(([cmd]) => cmd === "vault_set_sort_keys").map(([, args]) => args);
const savedTeam = () => h.saveTeamVaultObject.mock.calls.map(([, , item]) => item as Connection);
const teamHosts = () => useConnectionStore.getState().teamConnections["team-a"];

function seed(personal: Connection[], team: Connection[]) {
  h.personal = personal;
  useConnectionStore.setState({ connections: personal, teamConnections: { "team-a": team } });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.invoke.mockImplementation(async (cmd: string) => (cmd === "connection_list" ? h.personal : undefined));
  useTeamStore.setState({ teams: [{ id: "team-a" }] as never });
  useFolderStore.setState({ folders: [], teamFolders: {} });
  useHistoryStore.setState({ past: [], future: [] });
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
