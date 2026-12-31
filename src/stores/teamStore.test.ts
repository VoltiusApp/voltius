// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";
import type { Team, TeamMember, TeamRole } from "@/services/teamService";
import { makeTeam } from "@/test/team";

const api = vi.hoisted(() => ({
  listTeams: vi.fn(), listMembers: vi.fn(), listRoles: vi.fn(),
  createRole: vi.fn(), updateRole: vi.fn(), deleteRole: vi.fn(),
  assignMemberRole: vi.fn(), removeMemberRole: vi.fn(), removeMember: vi.fn(),
  listPendingInvitations: vi.fn(), fetchMyPendingInvitations: vi.fn(),
  createTeam: vi.fn(), addMember: vi.fn(), addMemberById: vi.fn(),
}));
vi.mock("@/services/teamService", () => api);
const tauri = vi.hoisted(() => ({ invoke: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/core", () => tauri);

import { useTeamStore } from "./teamStore.ts";

const team = (id: string, role_ids: string[] = []): Team => makeTeam(id, { role_ids });
const member = (user_id: string, role_ids: string[] = []): TeamMember =>
  ({ team_id: "t1", user_id, handle: "", public_key: "", invited_by_display_name: null, joined_at: "", role_ids });
const role = (id: string, permissions = 0): TeamRole =>
  ({ id, team_id: "t1", name: id, permissions, is_builtin: false, position: 0 } as TeamRole);

const get = () => useTeamStore.getState();

beforeEach(() => {
  localStorage.clear();
  Object.values(api).forEach((f) => f.mockReset());
  tauri.invoke.mockReset();
  useTeamStore.setState({
    teams: [], membersByTeam: {}, rolesByTeam: {}, pendingInvitationsByTeam: {},
    myPendingInvitations: [], activeTeamId: null, loading: false, self: null,
  });
});

test("loadTeams populates teams and auto-selects the first as active", async () => {
  api.listTeams.mockResolvedValue([team("t1"), team("t2")]);
  await get().loadTeams();
  expect(get().teams.map((t) => t.id)).toEqual(["t1", "t2"]);
  expect(get().activeTeamId).toBe("t1");
  expect(get().loading).toBe(false);
});

test("teamsLoaded turns on after a successful load, even of an unchanged empty list", async () => {
  useTeamStore.setState({ teams: [], teamsLoaded: false });
  api.listTeams.mockResolvedValueOnce([]);
  await get().loadTeams();
  expect(get().teamsLoaded).toBe(true);
});

test("loadTeams keeps the same array reference when data is unchanged (cache identity)", async () => {
  api.listTeams.mockResolvedValue([team("t1", ["r1"])]);
  await get().loadTeams();
  const first = get().teams;
  api.listTeams.mockResolvedValue([team("t1", ["r1"])]); // structurally identical
  await get().loadTeams();
  expect(get().teams).toBe(first); // same reference → no needless re-render
});

test("loadTeams failure clears loading and leaves teams intact", async () => {
  useTeamStore.setState({ teams: [team("t1")] });
  api.listTeams.mockRejectedValue(new Error("offline"));
  await get().loadTeams();
  expect(get().loading).toBe(false);
  expect(get().teams.map((t) => t.id)).toEqual(["t1"]); // pre-existing teams preserved on error
});

test("createTeam stores the listed row, since the create reply has no role_ids or owner_tier", async () => {
  api.createTeam.mockResolvedValue({ id: "t1", name: "Ops", owner_id: "o", created_at: "" });
  api.listTeams.mockResolvedValue([team("t1", ["owner"])]);
  api.listRoles.mockResolvedValue([role("owner", 5)]);
  const created = await get().createTeam("Ops");
  expect(created.id).toBe("t1");
  expect(get().teams).toEqual([team("t1", ["owner"])]);
  expect(get().activeTeamId).toBe("t1");
});

test("createTeam keeps a row with empty role_ids when the team list cannot be refetched", async () => {
  api.createTeam.mockResolvedValue({ id: "t1", name: "Ops", owner_id: "o", created_at: "" });
  api.listTeams.mockRejectedValue(new Error("offline"));
  await get().createTeam("Ops");
  expect(get().teams.map((t) => [t.id, t.role_ids])).toEqual([["t1", []]]);
});

test("loadMembers / loadRoles store by team id", async () => {
  api.listMembers.mockResolvedValue([member("u1")]);
  api.listRoles.mockResolvedValue([role("r1", 5)]);
  await get().loadMembers("t1");
  await get().loadRoles("t1");
  expect(get().membersByTeam.t1.map((m) => m.user_id)).toEqual(["u1"]);
  expect(get().rolesByTeam.t1.map((r) => r.id)).toEqual(["r1"]);
});

test("loadMembers keeps our own presence from the stream, not the server payload", async () => {
  get().setSelfOnline("me", true);
  api.listMembers.mockResolvedValue([
    { ...member("me"), is_online: false },
    { ...member("u1"), is_online: false },
  ]);
  await get().loadMembers("t1");
  expect(get().membersByTeam.t1.map((m) => m.is_online)).toEqual([true, false]);

  get().setSelfOnline("me", false);
  expect(get().membersByTeam.t1[0].is_online).toBe(false);
});

test("createRole appends to the team's roles", async () => {
  const r = role("r9", 7);
  api.createRole.mockResolvedValue(r);
  useTeamStore.setState({ rolesByTeam: { t1: [role("r1")] } });
  await get().createRole("t1", "r9", 7);
  expect(get().rolesByTeam.t1.map((x) => x.id)).toEqual(["r1", "r9"]);
});

test("updateRole merges updates; deleteRole removes", async () => {
  api.updateRole.mockResolvedValue(undefined);
  api.deleteRole.mockResolvedValue(undefined);
  useTeamStore.setState({ rolesByTeam: { t1: [role("r1", 1), role("r2", 2)] } });
  await get().updateRole("t1", "r1", { permissions: 99 });
  expect(get().rolesByTeam.t1.find((r) => r.id === "r1")!.permissions).toBe(99);
  await get().deleteRole("t1", "r2");
  expect(get().rolesByTeam.t1.map((r) => r.id)).toEqual(["r1"]);
});

test("assignMemberRole adds a role id once; removeMemberRole strips it", async () => {
  api.assignMemberRole.mockResolvedValue(undefined);
  api.removeMemberRole.mockResolvedValue(undefined);
  useTeamStore.setState({ membersByTeam: { t1: [member("u1", ["r1"])] } });
  await get().assignMemberRole("t1", "u1", "r2");
  expect(get().membersByTeam.t1[0].role_ids).toEqual(["r1", "r2"]);
  await get().assignMemberRole("t1", "u1", "r2"); // idempotent — not added twice
  expect(get().membersByTeam.t1[0].role_ids).toEqual(["r1", "r2"]);
  await get().removeMemberRole("t1", "u1", "r1");
  expect(get().membersByTeam.t1[0].role_ids).toEqual(["r2"]);
});

test("removeMember drops the member; removeTeam purges all team-scoped maps", async () => {
  api.removeMember.mockResolvedValue(undefined);
  useTeamStore.setState({
    teams: [team("t1")], membersByTeam: { t1: [member("u1"), member("u2")] },
    rolesByTeam: { t1: [role("r1")] }, pendingInvitationsByTeam: { t1: [] },
    activeTeamId: "t1",
  });
  await get().removeMember("t1", "u1");
  expect(get().membersByTeam.t1.map((m) => m.user_id)).toEqual(["u2"]);
  get().removeTeam("t1");
  expect(get().teams).toEqual([]);
  expect(get().membersByTeam.t1).toBeUndefined();
  expect(get().rolesByTeam.t1).toBeUndefined();
  expect(get().activeTeamId).toBeNull();
});

const cachedRoles = () => {
  const calls = tauri.invoke.mock.calls as unknown as [string, { key: string; value: string }][];
  const call = calls.find((c) => c[0] === "keychain_set" && c[1].key === "team_vault_roles");
  return call ? JSON.parse(call[1].value) : null;
};

// Rust checks the cached value's permission BITS, not role names: a custom-named
// role with write permissions would be denied by a name match.
test("loadTeams caches permission BITS per team, not role ids or names", async () => {
  api.listTeams.mockResolvedValue([team("t1", ["r-uuid-1"])]);
  api.listRoles.mockResolvedValue([{ ...role("r-uuid-1", 13), name: "custom-writer" }]);
  await get().loadTeams();
  expect(cachedRoles()).toEqual({ t1: 13 });
});

test("loadTeams unions the bits of every role a member holds", async () => {
  api.listTeams.mockResolvedValue([team("t1", ["r1", "r2"])]);
  api.listRoles.mockResolvedValue([role("r1", 5), role("r2", 8)]);
  await get().loadTeams();
  expect(cachedRoles()).toEqual({ t1: 13 });
});

test("loadTeams caches freshly served override masks even when nothing else changed", async () => {
  const before = { ...team("t1", ["r1"]), permission_allow: 0, permission_deny: 0 };
  useTeamStore.setState({ teams: [before] });
  api.listTeams.mockResolvedValue([{ ...before, permission_deny: 8 }]);
  api.listRoles.mockResolvedValue([role("r1", 13)]);
  await get().loadTeams();
  expect(get().teams[0].permission_deny).toBe(8);
  expect(cachedRoles()).toEqual({ t1: 5 });
});

test("loadTeams omits a team whose roles cannot be resolved", async () => {
  api.listTeams.mockResolvedValue([team("t1", ["r1"])]);
  api.listRoles.mockRejectedValue(new Error("offline"));
  await get().loadTeams();
  expect(cachedRoles()).toEqual({});
});

test("loadTeams replaces the list when only the owner's tier changed", async () => {
  api.listTeams.mockResolvedValue([{ ...team("t1"), owner_tier: "teams" }]);
  await get().loadTeams();
  const before = get().teams;
  api.listTeams.mockResolvedValue([{ ...team("t1"), owner_tier: "business" }]);
  await get().loadTeams();
  expect(get().teams).not.toBe(before);
  expect(get().teams[0].owner_tier).toBe("business");
});
