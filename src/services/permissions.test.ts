import { test, expect, describe, it } from "vitest";
import {
  resolveCan, PERM_BITS, effectivePermissions, isPrimaryOwner, dropsConnectSource, resolveMemberReadOnlyReason,
  PERMISSION_GROUPS, resolveObjectPermissions, ALL_PERMISSION_BITS, OBJECT_RULE_BITS, OBJECT_RULE_ROWS,
  lostAccessToLapse, canEditConnectionsIn, planLapsedFor, hasNarrowerException, unmetRequirement, withDependencies,
  type Permission, type PermissionSnapshot, type RuleEntry,
} from "./permissions.ts";
import type { Team, TeamRole } from "@/services/teamService";
import type { Vault } from "@/stores/vaultStore";
import { makeMember, makeRole, makeTeam } from "@/test/team";

const role = makeRole;
const member = makeMember;
const team = (id: string, role_ids: string[]): Team => makeTeam(id, { role_ids });
function vault(id: string, teamId?: string): Vault {
  return teamId ? { id, name: id, teamId } : { id, name: id };
}
function snap(over: Partial<PermissionSnapshot> = {}): PermissionSnapshot {
  return { myUserId: "u1", teams: [], membersByTeam: {}, rolesByTeam: {}, vaults: [], ...over };
}

test("personal vault always allowed, even with no user", () => {
  expect(resolveCan(snap({ myUserId: "" }), "VIEW_SECRETS", "personal")).toBe(true);
});

test("a personal vault turned into a team vault is gated by its team roles", () => {
  const s = snap({
    vaults: [vault("personal", "t1")],
    rolesByTeam: { t1: [role("r1", PERM_BITS.CONNECT)] },
    membersByTeam: { t1: [member("u1", ["r1"])] },
  });
  expect(resolveCan(s, "CONNECT", "personal")).toBe(true);
  expect(resolveCan(s, "EDIT_KEYS", "personal")).toBe(false);
});

test("known non-team vault is allowed", () => {
  expect(resolveCan(snap({ vaults: [vault("v1")] }), "EDIT_CONNECTIONS", "v1")).toBe(true);
});

test("no user id → denied for a team vault", () => {
  const s = snap({ myUserId: "", vaults: [vault("v1", "t1")] });
  expect(resolveCan(s, "VIEW_SECRETS", "v1")).toBe(false);
});

test("member found: bit set grants, bit clear denies (via vault.teamId)", () => {
  const s = snap({
    vaults: [vault("v1", "t1")],
    rolesByTeam: { t1: [role("r1", PERM_BITS.CONNECT)] },
    membersByTeam: { t1: [member("u1", ["r1"])] },
  });
  expect(resolveCan(s, "CONNECT", "v1")).toBe(true);
  expect(resolveCan(s, "EDIT_KEYS", "v1")).toBe(false);
});

test("teamId resolves from vaultId directly when vault not found", () => {
  const s = snap({
    rolesByTeam: { t1: [role("r1", PERM_BITS.MANAGE_MEMBERS)] },
    membersByTeam: { t1: [member("u1", ["r1"])] },
  });
  expect(resolveCan(s, "MANAGE_MEMBERS", "t1")).toBe(true);
});

test("a bare team id gates the same as the local vault row of that team", () => {
  const s = snap({
    vaults: [vault("v1", "t1")],
    rolesByTeam: { t1: [role("r1", PERM_BITS.MANAGE_MEMBERS)] },
    membersByTeam: { t1: [member("u1", ["r1"])] },
  });
  for (const p of ["MANAGE_MEMBERS", "MANAGE_ROLES"] as const) {
    expect(resolveCan(s, p, "t1")).toBe(resolveCan(s, p, "v1"));
  }
  expect(resolveCan(s, "MANAGE_MEMBERS", "t1")).toBe(true);
});

test("members loaded but user not a member → denied", () => {
  const s = snap({
    rolesByTeam: { t1: [role("r1", PERM_BITS.VIEW_SECRETS)] },
    membersByTeam: { t1: [member("someone-else", ["r1"])] },
  });
  expect(resolveCan(s, "VIEW_SECRETS", "t1")).toBe(false);
});

test("fallback (members not loaded): grants via team.role_ids + roles", () => {
  const s = snap({
    teams: [team("t1", ["r1"])],
    rolesByTeam: { t1: [role("r1", PERM_BITS.EDIT_SNIPPETS)] },
  });
  expect(resolveCan(s, "EDIT_SNIPPETS", "t1")).toBe(true);
  expect(resolveCan(s, "MANAGE_VAULT", "t1")).toBe(false);
});

test("fallback denies when team unknown or roles empty", () => {
  expect(resolveCan(snap({ teams: [] }), "VIEW_SECRETS", "t1")).toBe(false);
  expect(
    resolveCan(snap({ teams: [team("t1", ["r1"])], rolesByTeam: { t1: [] } }), "VIEW_SECRETS", "t1"),
  ).toBe(false);
});

describe("effectivePermissions with member overrides", () => {
  const roles: TeamRole[] = [
    { id: "r1", team_id: "t1", name: "editor", permissions: PERM_BITS.CONNECT | PERM_BITS.VIEW_SECRETS, is_builtin: true, position: 2, created_at: "" },
  ];

  it("returns the role union when no override is present", () => {
    expect(effectivePermissions({ role_ids: ["r1"] }, roles, false)).toBe(
      PERM_BITS.CONNECT | PERM_BITS.VIEW_SECRETS,
    );
  });

  it("adds allowed bits the roles do not grant", () => {
    expect(
      effectivePermissions({ role_ids: ["r1"], permission_allow: PERM_BITS.EDIT_KEYS }, roles, false),
    ).toBe(PERM_BITS.CONNECT | PERM_BITS.VIEW_SECRETS | PERM_BITS.EDIT_KEYS);
  });

  it("removes denied bits the roles do grant", () => {
    expect(
      effectivePermissions({ role_ids: ["r1"], permission_deny: PERM_BITS.VIEW_SECRETS }, roles, false),
    ).toBe(PERM_BITS.CONNECT);
  });

  it("lets deny win when a role-granted bit is in both allow and deny masks", () => {
    expect(
      effectivePermissions(
        { role_ids: ["r1"], permission_allow: PERM_BITS.VIEW_SECRETS, permission_deny: PERM_BITS.VIEW_SECRETS },
        roles, false,
      ),
    ).toBe(PERM_BITS.CONNECT);
  });

  it("grants an allowed bit to a member holding no roles", () => {
    expect(
      effectivePermissions({ role_ids: [], permission_allow: PERM_BITS.CONNECT }, roles, false),
    ).toBe(PERM_BITS.CONNECT);
  });
});

describe("dropsConnectSource", () => {
  const roles: TeamRole[] = [role("r1", PERM_BITS.CONNECT), role("r2", PERM_BITS.EDIT_KEYS)];
  const held = { ...member("u1", ["r1", "r2"]), permission_allow: 0, permission_deny: 0 };

  it("is true when a held role carrying CONNECT is removed", () => {
    expect(dropsConnectSource(held, roles, { role_ids: ["r2"], allow: 0, deny: 0 }, false)).toBe(true);
  });

  it("is false when a role without CONNECT is removed", () => {
    expect(dropsConnectSource(held, roles, { role_ids: ["r1"], allow: 0, deny: 0 }, false)).toBe(false);
  });

  it("is true when CONNECT is newly denied, false when already denied", () => {
    expect(dropsConnectSource(held, roles, { role_ids: ["r1", "r2"], allow: 0, deny: PERM_BITS.CONNECT }, false)).toBe(true);
    const denied = { ...held, permission_deny: PERM_BITS.CONNECT };
    expect(dropsConnectSource(denied, roles, { role_ids: ["r1", "r2"], allow: 0, deny: PERM_BITS.CONNECT }, false)).toBe(false);
  });

  it("is true when CONNECT leaves the allow mask", () => {
    const allowed = { ...member("u1", []), permission_allow: PERM_BITS.CONNECT, permission_deny: 0 };
    expect(dropsConnectSource(allowed, roles, { role_ids: [], allow: 0, deny: 0 }, false)).toBe(true);
  });

  it("locked: allow is ignored, but a removed role or a new deny still counts", () => {
    const allowed = { ...member("u1", []), permission_allow: PERM_BITS.CONNECT, permission_deny: 0 };
    expect(dropsConnectSource(allowed, roles, { role_ids: [], allow: 0, deny: 0 }, true)).toBe(false);
    expect(dropsConnectSource(held, roles, { role_ids: ["r2"], allow: 0, deny: 0 }, true)).toBe(true);
    expect(dropsConnectSource(held, roles, { role_ids: ["r1", "r2"], allow: 0, deny: PERM_BITS.CONNECT }, true)).toBe(true);
  });

  it("is false for unrelated bits and for adding a role", () => {
    expect(dropsConnectSource(held, roles, { role_ids: ["r1", "r2"], allow: 0, deny: PERM_BITS.EDIT_KEYS }, false)).toBe(false);
    const bare = member("u1", []);
    expect(dropsConnectSource(bare, roles, { role_ids: ["r1"], allow: 0, deny: 0 }, false)).toBe(false);
  });
});

describe("View secrets dependency (mirror of server with_dependencies)", () => {
  const edits = PERM_BITS.EDIT_CONNECTIONS | PERM_BITS.EDIT_IDENTITIES | PERM_BITS.EDIT_KEYS;
  const others = PERM_BITS.VIEW | PERM_BITS.CONNECT | PERM_BITS.EDIT_FOLDERS | PERM_BITS.EDIT_SNIPPETS;

  it("drops the edits of what holds a secret, and only those", () => {
    expect(withDependencies(others | edits)).toBe(others);
    expect(withDependencies(others | edits | PERM_BITS.VIEW_SECRETS)).toBe(others | edits | PERM_BITS.VIEW_SECRETS);
  });

  it("drops them with Connect, since View secrets goes too", () => {
    expect(withDependencies(PERM_BITS.VIEW | PERM_BITS.VIEW_SECRETS | edits)).toBe(PERM_BITS.VIEW);
  });

  it("names what is missing", () => {
    expect(unmetRequirement("EDIT_KEYS", others)).toBe("VIEW_SECRETS");
    expect(unmetRequirement("VIEW_SECRETS", PERM_BITS.VIEW)).toBe("CONNECT");
    expect(unmetRequirement("EDIT_KEYS", others | PERM_BITS.VIEW_SECRETS)).toBeNull();
    expect(unmetRequirement("EDIT_SNIPPETS", 0)).toBeNull();
    expect(unmetRequirement("VIEW_SECRETS", PERM_BITS.ADMINISTRATOR)).toBeNull();
  });
});

describe("Connect dependency (mirror of server with_dependencies)", () => {
  it("View secrets and Copy secrets without Connect grant nothing", () => {
    const roles = [role("r1", PERM_BITS.VIEW | PERM_BITS.VIEW_SECRETS | PERM_BITS.COPY_SECRETS)];
    expect(effectivePermissions({ role_ids: ["r1"] }, roles, false)).toBe(PERM_BITS.VIEW);
  });

  it("denying Connect on an object also removes its secrets", () => {
    const roles = [role("r1", PERM_BITS.VIEW | PERM_BITS.CONNECT | PERM_BITS.VIEW_SECRETS | PERM_BITS.COPY_SECRETS)];
    const entries: RuleEntry[] = [{ subject_type: "everyone", subject_id: null, allow: 0, deny: PERM_BITS.CONNECT }];
    expect(resolveObjectPermissions({ ...member("u1", ["r1"]) }, roles, entries, false)).toBe(PERM_BITS.VIEW);
  });

  it("Administrator satisfies the dependency", () => {
    const roles = [role("r1", PERM_BITS.ADMINISTRATOR | PERM_BITS.VIEW_SECRETS)];
    expect(effectivePermissions({ role_ids: ["r1"] }, roles, false)).toBe(PERM_BITS.ADMINISTRATOR | PERM_BITS.VIEW_SECRETS);
  });
});

describe("resolveMemberReadOnlyReason", () => {
  const admin = role("r-admin", 0, { position: 0 });
  const target = role("r-target", 0, { position: 1 });

  function reason(over: Partial<Parameters<typeof resolveMemberReadOnlyReason>[0]> = {}) {
    return resolveMemberReadOnlyReason({
      canManageMembers: true,
      isTargetOwner: false,
      isMe: false,
      viewerRoleIds: ["r-admin"],
      targetRoleIds: ["r-target"],
      teamRoles: [admin, target],
      offendingBits: 0,
      ...over,
    });
  }

  it("no manage permission wins first", () => {
    expect(reason({ canManageMembers: false })).toBe("noManage");
  });

  it("target is owner", () => {
    expect(reason({ isTargetOwner: true })).toBe("owner");
  });

  it("editing yourself", () => {
    expect(reason({ isMe: true })).toBe("self");
  });

  it("viewer strictly above target: no reason", () => {
    expect(reason()).toBeNull();
  });

  it("viewer at or below target's position: higherRole", () => {
    expect(reason({ viewerRoleIds: ["r-target"], targetRoleIds: ["r-admin"] })).toBe("higherRole");
  });

  it("absent viewer fails closed: higherRole", () => {
    expect(reason({ viewerRoleIds: null })).toBe("higherRole");
  });

  it("roleless viewer fails closed: higherRole", () => {
    expect(reason({ viewerRoleIds: [] })).toBe("higherRole");
  });

  it("roleless target passes hierarchy", () => {
    expect(reason({ targetRoleIds: [] })).toBeNull();
  });

  it("hierarchy passes but offending bits remain: notHeld", () => {
    expect(reason({ offendingBits: PERM_BITS.VIEW_SECRETS })).toBe("notHeld");
  });
});

test("PERMISSION_GROUPS partitions every Permission exactly once", () => {
  const allPermissions = Object.keys(PERM_BITS) as Permission[];
  const grouped = PERMISSION_GROUPS.flatMap((g) => g.permissions);
  expect(new Set(grouped).size).toBe(grouped.length);
  expect([...grouped].sort()).toEqual([...allPermissions].sort());
});

test("resolveCan uses team-level deny in the team fallback (before membersByTeam loads)", () => {
  const s = snap({
    teams: [{ id: "t1", name: "t1", owner_id: "o", owner_tier: "business", created_at: "", role_ids: ["r1"], permission_deny: PERM_BITS.VIEW_SECRETS }],
    rolesByTeam: { t1: [role("r1", PERM_BITS.VIEW_SECRETS | PERM_BITS.CONNECT)] },
  });
  expect(resolveCan(s, "VIEW_SECRETS", "t1")).toBe(false);
  expect(resolveCan(s, "CONNECT", "t1")).toBe(true);
});

const B = PERM_BITS;
const everyone = (allow: number, deny = 0): RuleEntry => ({ subject_type: "everyone", subject_id: null, allow, deny });
const roleRule = (id: string, allow: number, deny = 0): RuleEntry => ({ subject_type: "role", subject_id: id, allow, deny });
const memberRule = (id: string, allow: number, deny = 0): RuleEntry => ({ subject_type: "member", subject_id: id, allow, deny });
const m = (roleIds: string[], allow = 0, deny = 0) => ({ ...member("u1", roleIds), permission_allow: allow, permission_deny: deny });

describe("resolveObjectPermissions (mirror of server object_permissions)", () => {
  const roles = [role("dev", B.VIEW | B.CONNECT), role("ops", B.VIEW | B.EDIT_CONNECTIONS), role("own", B.ADMINISTRATOR)];

  it("no rule set returns the team mask", () => {
    expect(resolveObjectPermissions(m(["dev"]), roles, null, false)).toBe(B.VIEW | B.CONNECT);
  });
  it("@everyone deny removes, then a role allow restores (more specific wins)", () => {
    const p = resolveObjectPermissions(m(["dev"]), roles, [everyone(0, B.CONNECT), roleRule("dev", B.CONNECT)], false);
    expect(p & B.CONNECT).toBe(B.CONNECT);
  });
  it("within the role layer allow beats deny", () => {
    const p = resolveObjectPermissions(m(["dev", "ops"]), roles, [roleRule("dev", 0, B.CONNECT), roleRule("ops", B.CONNECT)], false);
    expect(p & B.CONNECT).toBe(B.CONNECT);
  });
  it("a member rule beats every role rule", () => {
    const p = resolveObjectPermissions(m(["dev"]), roles, [roleRule("dev", B.CONNECT), memberRule("u1", 0, B.CONNECT)], false);
    expect(p & B.CONNECT).toBe(0);
  });
  it("D8: a team-level deny stays absolute", () => {
    const p = resolveObjectPermissions(m(["dev"], 0, B.CONNECT), roles, [memberRule("u1", B.CONNECT)], false);
    expect(p & B.CONNECT).toBe(0);
  });
  it("no VIEW means nothing at all", () => {
    expect(resolveObjectPermissions(m(["dev"]), roles, [everyone(0, B.VIEW)], false)).toBe(0);
  });
  it("Administrator ignores rules but not the team deny", () => {
    expect(resolveObjectPermissions(m(["own"], 0, B.COPY_SECRETS), roles, [everyone(0, B.VIEW)], false))
      .toBe(ALL_PERMISSION_BITS & ~B.COPY_SECRETS);
  });
});

test("object rules never carry Administrator or team-only bits", () => {
  expect(OBJECT_RULE_BITS & B.ADMINISTRATOR).toBe(0);
  expect(OBJECT_RULE_BITS & B.INVITE_MEMBERS).toBe(0);
  for (const rows of Object.values(OBJECT_RULE_ROWS)) {
    for (const p of rows) expect(OBJECT_RULE_BITS & B[p]).toBe(B[p]);
  }
});

test("View leads the data-access group and Administrator has its own group first", () => {
  expect(PERMISSION_GROUPS[0]).toEqual({ key: "administration", permissions: ["ADMINISTRATOR"] });
  expect(PERMISSION_GROUPS[1].permissions[0]).toBe("VIEW");
});

describe("resolveCan with an object id", () => {
  const base = snap({
    vaults: [vault("t1", "t1")],
    rolesByTeam: { t1: [role("r1", PERM_BITS.VIEW | PERM_BITS.CONNECT | PERM_BITS.VIEW_SECRETS | PERM_BITS.EDIT_CONNECTIONS)] },
    membersByTeam: { t1: [member("u1", ["r1"])] },
    objectAccess: {
      t1: {
        locked: { type: "connection", ruleSetId: "s1", myPermissions: PERM_BITS.VIEW, parentId: null, deleted: false },
        opened: { type: "connection", ruleSetId: "s2", myPermissions: PERM_BITS.VIEW | PERM_BITS.CONNECT, parentId: null, deleted: false },
      },
    },
  });

  it("reads the object's mask, not the team's", () => {
    expect(resolveCan(base, "EDIT_CONNECTIONS", "t1", "locked")).toBe(false);
    expect(resolveCan(base, "CONNECT", "t1", "opened")).toBe(true);
  });
  it("falls back to the team mask for an object with no entry", () => {
    expect(resolveCan(base, "EDIT_CONNECTIONS", "t1", "unknown")).toBe(true);
  });
  it("reads given team bits instead of the roster at team level", () => {
    const s = { ...base, teamBits: { t1: PERM_BITS.EDIT_SNIPPETS } };
    expect(resolveCan(s, "EDIT_SNIPPETS", "t1")).toBe(true);
    expect(resolveCan(s, "EDIT_CONNECTIONS", "t1")).toBe(false);
    expect(resolveCan(s, "CONNECT", "t1", "opened")).toBe(true);
    expect(resolveCan(s, "EDIT_CONNECTIONS", "t1", "unknown")).toBe(false);
  });
  it("ignores the object id in a personal vault", () => {
    expect(resolveCan(snap({ objectAccess: base.objectAccess }), "EDIT_CONNECTIONS", "personal", "locked")).toBe(true);
  });
});

test("isPrimaryOwner compares the team's owner_id with the signed-in user", () => {
  expect(isPrimaryOwner({ owner_id: "u1" }, "u1")).toBe(true);
  expect(isPrimaryOwner({ owner_id: "u1" }, "u2")).toBe(false);
  expect(isPrimaryOwner({ owner_id: "" }, "")).toBe(false);
  expect(isPrimaryOwner(undefined, "u1")).toBe(false);
});

describe("lapse principle (mirror of server lapse math)", () => {
  const builtin = role("member", B.VIEW | B.CONNECT | B.VIEW_SECRETS | B.EDIT_KEYS, { is_builtin: true });
  const custom = role("auditor", B.VIEW_AUDIT_LOG | B.ADMINISTRATOR);
  const roles = [builtin, custom];

  it("custom roles grant nothing when locked", () => {
    expect(effectivePermissions({ role_ids: ["auditor"] }, roles, true)).toBe(0);
    expect(effectivePermissions({ role_ids: ["auditor"] }, roles, false) & B.VIEW_AUDIT_LOG).not.toBe(0);
  });

  it("locked ignores allows and keeps denied bits off", () => {
    const p = effectivePermissions(
      { role_ids: ["member"], permission_allow: B.VIEW_AUDIT_LOG | B.EDIT_KEYS, permission_deny: B.VIEW_SECRETS }, roles, true);
    expect(p).toBe(B.VIEW | B.CONNECT);
  });

  it("locked object rules keep only deny layers", () => {
    const entries = [everyone(0, B.VIEW), memberRule("u1", B.VIEW)];
    expect(resolveObjectPermissions(m(["member"]), roles, entries, true)).toBe(0);
    expect(resolveObjectPermissions(m(["member"]), roles, [memberRule("u2", 0, B.VIEW)], true))
      .toBe(B.VIEW | B.CONNECT | B.VIEW_SECRETS | B.EDIT_KEYS);
  });

  it("a custom-role administrator loses the bypass when locked", () => {
    const both = m(["member", "auditor"]);
    expect(resolveObjectPermissions(both, roles, null, false)).toBe(ALL_PERMISSION_BITS);
    expect(resolveObjectPermissions(both, roles, null, true)).toBe(builtin.permissions);
    expect(resolveObjectPermissions(both, roles, [everyone(0, B.VIEW)], true)).toBe(0);
  });

  it("a built-in administrator keeps the bypass when locked", () => {
    const owner = role("owner", B.ADMINISTRATOR, { is_builtin: true });
    expect(resolveObjectPermissions(m(["owner"]), [owner], [everyone(0, B.VIEW)], true)).toBe(ALL_PERMISSION_BITS);
  });

  it("a role-layer deny aimed at a held custom role still applies when locked", () => {
    const both = m(["member", "auditor"]);
    expect(resolveObjectPermissions(both, roles, [roleRule("auditor", 0, B.EDIT_KEYS)], true))
      .toBe(B.VIEW | B.CONNECT | B.VIEW_SECRETS);
    expect(resolveObjectPermissions(both, roles, [roleRule("auditor", 0, B.VIEW)], true)).toBe(0);
  });

  it("locked is never wider than Business", () => {
    const bits = [B.VIEW, B.CONNECT, B.VIEW_SECRETS, B.COPY_SECRETS, B.EDIT_CONNECTIONS];
    const masks = Array.from({ length: 1 << bits.length }, (_, i) =>
      bits.reduce((acc, b, j) => (i & (1 << j) ? acc | b : acc), 0));
    for (const base of masks) {
      const layered = [role("b", base, { is_builtin: true }), role("c", base ^ masks[masks.length - 1])];
      for (const allow of masks) {
        for (const deny of masks) {
          const entries = [everyone(allow, deny), roleRule("b", deny, allow), roleRule("c", allow, deny), memberRule("u1", allow, deny)];
          const who = m(["b", "c"], allow, deny & ~base);
          const locked = resolveObjectPermissions(who, layered, entries, true);
          const business = resolveObjectPermissions(who, layered, entries, false);
          expect(locked & ~business, `base=${base} allow=${allow} deny=${deny}`).toBe(0);
        }
      }
    }
  });

  it("lostAccessToLapse is true only when a Business grant carried Connect", () => {
    expect(lostAccessToLapse({ role_ids: [], permission_allow: B.VIEW | B.CONNECT }, roles)).toBe(true);
    expect(lostAccessToLapse({ role_ids: ["member"] }, roles)).toBe(false);
    expect(lostAccessToLapse({ role_ids: ["member"], permission_deny: B.CONNECT }, roles)).toBe(false);
  });

  it("planLapsedFor needs a listed team below Business that lost Connect to the lapse", () => {
    const grant = { role_ids: [], permission_allow: B.VIEW | B.CONNECT };
    expect(planLapsedFor({ ...grant, owner_tier: "teams" }, roles)).toBe(true);
    expect(planLapsedFor({ ...grant, owner_tier: "business" }, roles)).toBe(false);
    expect(planLapsedFor({ role_ids: ["member"], owner_tier: "teams" }, roles)).toBe(false);
    expect(planLapsedFor(undefined, roles)).toBe(false);
  });

  it("canEditConnectionsIn reads the team's plan", () => {
    const editor = role("editor", B.VIEW | B.CONNECT | B.VIEW_SECRETS | B.EDIT_CONNECTIONS);
    const s = {
      teams: [{ id: "t1", name: "t", owner_id: "o", owner_tier: "teams", created_at: "", role_ids: [] }],
      membersByTeam: { t1: [member("u1", ["editor"])] },
      rolesByTeam: { t1: [editor] },
    };
    expect(canEditConnectionsIn("t1", "u1", s)).toBe(false);
    s.teams[0].owner_tier = "business";
    expect(canEditConnectionsIn("t1", "u1", s)).toBe(true);
  });

  it("canEditConnectionsIn always allows the personal vault", () => {
    const s = { teams: [], membersByTeam: { personal: [member("u1", [])] }, rolesByTeam: { personal: [role("x", 0)] } };
    expect(canEditConnectionsIn("personal", "u1", s)).toBe(true);
  });
});

describe("hasNarrowerException", () => {
  const C = PERM_BITS.CONNECT;
  const rule = (subject_type: RuleEntry["subject_type"], subject_id: string | null, allow: number, deny: number): RuleEntry =>
    ({ subject_type, subject_id, allow, deny });
  const members = [
    { user_id: "a", role_ids: ["r1"] },
    { user_id: "b", role_ids: ["r1", "r2"] },
    { user_id: "c", role_ids: ["r3"] },
  ];

  it("flags an everyone deny that a role allow reopens", () => {
    const entries = [rule("everyone", null, 0, C), rule("role", "r3", C, 0)];
    expect(hasNarrowerException(entries, { type: "everyone" }, C, false, false, members)).toBe(true);
  });

  it("ignores rules on other permissions", () => {
    const entries = [rule("everyone", null, 0, C), rule("role", "r3", PERM_BITS.EDIT_KEYS, 0)];
    expect(hasNarrowerException(entries, { type: "everyone" }, C, false, false, members)).toBe(false);
  });

  it("ignores allows under a business lock, which drops them", () => {
    const entries = [rule("everyone", null, 0, C), rule("member", "c", C, 0)];
    expect(hasNarrowerException(entries, { type: "everyone" }, C, false, true, members)).toBe(false);
  });

  it("flags a role allow undone by a deny on one of its members", () => {
    const entries = [rule("role", "r1", C, 0), rule("member", "a", 0, C)];
    expect(hasNarrowerException(entries, { type: "role", id: "r1" }, C, true, false, members)).toBe(true);
  });

  it("ignores member rules for people outside the role", () => {
    const entries = [rule("role", "r1", C, 0), rule("member", "c", 0, C)];
    expect(hasNarrowerException(entries, { type: "role", id: "r1" }, C, true, false, members)).toBe(false);
  });

  it("flags a role deny reopened by another role a member also holds", () => {
    const entries = [rule("role", "r1", 0, C), rule("role", "r2", C, 0)];
    expect(hasNarrowerException(entries, { type: "role", id: "r1" }, C, false, false, members)).toBe(true);
  });

  it("does not flag a role allow over another role's deny, since role allows win", () => {
    const entries = [rule("role", "r1", C, 0), rule("role", "r2", 0, C)];
    expect(hasNarrowerException(entries, { type: "role", id: "r1" }, C, true, false, members)).toBe(false);
  });

  it("never flags the member tab, which already shows the resolved result", () => {
    const entries = [rule("member", "a", 0, C)];
    expect(hasNarrowerException(entries, { type: "member", id: "a" }, C, true, false, members)).toBe(false);
  });
});
