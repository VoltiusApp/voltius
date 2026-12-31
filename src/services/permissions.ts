import type { Team, TeamMember, TeamRole } from "@/services/teamService";
import type { Vault } from "@/stores/vaultStore";
import { vaultById } from "@/services/vaultLookup";
import type { TeamObjectType } from "@/services/teamObjects";
import type { ObjectAccessIndex } from "@/stores/teamObjectAccessStore";
import type { MemberDraft, RuleLayers } from "@/services/permissionPreview";
import { isBusinessLocked, teamLocked } from "@/stores/subscriptionTier";

export type Permission =
  | "VIEW_SECRETS"
  | "COPY_SECRETS"
  | "CONNECT"
  | "EDIT_CONNECTIONS"
  | "EDIT_IDENTITIES"
  | "EDIT_KEYS"
  | "EDIT_FOLDERS"
  | "VIEW_AUDIT_LOG"
  | "INVITE_MEMBERS"
  | "MANAGE_MEMBERS"
  | "CREATE_CUSTOM_ROLES"
  | "MANAGE_VAULT"
  | "START_TERMINAL_SESSION"
  | "JOIN_TERMINAL_SESSION"
  | "VIEW_TERMINAL_SESSIONS"
  | "MANAGE_ROLES"
  | "EDIT_SNIPPETS"
  | "VIEW"
  | "ADMINISTRATOR";

// Bitmask values for each permission — must stay in sync with server/src/permissions.rs
// JS bitwise ops coerce to 32-bit signed, so bit 31 and above cannot be used here.
export const PERM_BITS: Record<Permission, number> = {
  VIEW_SECRETS:           1 << 0,   //     1
  COPY_SECRETS:           1 << 1,   //     2
  CONNECT:                1 << 2,   //     4
  EDIT_CONNECTIONS:       1 << 3,   //     8
  EDIT_IDENTITIES:        1 << 4,   //    16
  EDIT_KEYS:              1 << 5,   //    32
  EDIT_FOLDERS:           1 << 6,   //    64
  VIEW_AUDIT_LOG:         1 << 7,   //   128
  INVITE_MEMBERS:         1 << 8,   //   256
  MANAGE_MEMBERS:         1 << 9,   //   512
  CREATE_CUSTOM_ROLES:    1 << 10,  //  1024 — retired, kept for compat
  MANAGE_VAULT:           1 << 11,  //  2048
  START_TERMINAL_SESSION: 1 << 12,  //  4096
  JOIN_TERMINAL_SESSION:  1 << 13,  //  8192
  VIEW_TERMINAL_SESSIONS: 1 << 14,  // 16384
  MANAGE_ROLES:           1 << 15,  // 32768
  EDIT_SNIPPETS:          1 << 16,  // 65536
  VIEW:                   1 << 17,  // 131072
  ADMINISTRATOR:          1 << 18,  // 262144
};

// Same check as the server's `require_vault_manager`.
export const VAULT_MANAGER_BITS = PERM_BITS.MANAGE_VAULT | PERM_BITS.ADMINISTRATOR;

export const ALL_PERMISSION_BITS = Object.values(PERM_BITS).reduce((a, b) => a | b, 0);

export const OBJECT_RULE_BITS = PERM_BITS.VIEW | PERM_BITS.CONNECT | PERM_BITS.VIEW_SECRETS
  | PERM_BITS.COPY_SECRETS | PERM_BITS.EDIT_CONNECTIONS | PERM_BITS.EDIT_IDENTITIES | PERM_BITS.EDIT_KEYS
  | PERM_BITS.EDIT_FOLDERS | PERM_BITS.EDIT_SNIPPETS | PERM_BITS.MANAGE_ROLES;

export const OBJECT_RULE_PERMISSIONS = (Object.keys(PERM_BITS) as Permission[]).filter((p) => (OBJECT_RULE_BITS & PERM_BITS[p]) !== 0);

export type OverrideState = "deny" | "inherit" | "allow";

export function overrideStateOf(permission: Permission, allow: number, deny: number): OverrideState {
  const bit = PERM_BITS[permission];
  if ((deny & bit) !== 0) return "deny";
  if ((allow & bit) !== 0) return "allow";
  return "inherit";
}

export function applyOverrideState(
  permission: Permission,
  allow: number,
  deny: number,
  next: OverrideState,
): { allow: number; deny: number } {
  const bit = PERM_BITS[permission];
  const clearedAllow = allow & ~bit;
  const clearedDeny = deny & ~bit;
  if (next === "allow") return { allow: clearedAllow | bit, deny: clearedDeny };
  if (next === "deny") return { allow: clearedAllow, deny: clearedDeny | bit };
  return { allow: clearedAllow, deny: clearedDeny };
}

export type RuleSubjectType = "everyone" | "role" | "member";
export type RuleSubject = { type: "everyone" } | { type: "role" | "member"; id: string };

export const ruleSubjectOf = (e: RuleEntry): RuleSubject =>
  e.subject_type === "everyone" ? { type: "everyone" } : { type: e.subject_type, id: e.subject_id! };
export const ruleSubjectKey = (s: RuleSubject) => (s.type === "everyone" ? "everyone" : `${s.type}:${s.id}`);

export interface RuleEntry {
  subject_type: RuleSubjectType;
  subject_id: string | null;
  allow: number;
  deny: number;
}

type Masks = { role_ids: string[]; permission_allow?: number; permission_deny?: number };
type MemberMasks = Masks & { user_id?: string };

export const RULE_LAYER_ORDER = [
  { kind: "everyoneDeny", field: "everyone_deny", op: "remove" },
  { kind: "everyoneAllow", field: "everyone_allow", op: "add" },
  { kind: "rolesDeny", field: "roles_deny", op: "remove" },
  { kind: "rolesAllow", field: "roles_allow", op: "add" },
  { kind: "memberDeny", field: "member_deny", op: "remove" },
  { kind: "memberAllow", field: "member_allow", op: "add" },
  { kind: "teamDenyLast", field: "team_deny", op: "remove" },
] as const;
export type RuleLayerDef = (typeof RULE_LAYER_ORDER)[number];

export const appliesViaRole = (member: { role_ids: string[] }, e: RuleEntry) =>
  e.subject_type === "role" && member.role_ids.includes(e.subject_id ?? "");

export function layersFromEntries(member: { role_ids: string[]; user_id?: string }, entries: RuleEntry[]): RuleLayers {
  const layer = (match: (e: RuleEntry) => boolean) => entries.filter(match).reduce(
    (acc, e) => ({ allow: acc.allow | e.allow, deny: acc.deny | e.deny }), { allow: 0, deny: 0 });
  const every = layer((e) => e.subject_type === "everyone");
  const byRole = layer((e) => appliesViaRole(member, e));
  const mine = layer((e) => e.subject_type === "member" && e.subject_id === member.user_id);
  return {
    everyone_allow: every.allow, everyone_deny: every.deny,
    roles_allow: byRole.allow, roles_deny: byRole.deny,
    member_allow: mine.allow, member_deny: mine.deny,
  };
}

export function foldRuleLayers(
  start: number, layers: RuleLayers, teamDeny: number, locked: boolean,
  observe?: (layer: RuleLayerDef, before: number, after: number) => void,
): number {
  return RULE_LAYER_ORDER.reduce((p, l) => {
    if (locked && l.op === "add") return p;
    const bits = l.field === "team_deny" ? teamDeny : layers[l.field];
    const next = l.op === "add" ? p | bits : p & ~bits;
    observe?.(l, p, next);
    return next;
  }, start);
}

// Preview only; decisions read the server's my_permissions. Keep in sync with object_permissions() in server/src/permissions.rs.
export function maskFromLayers(base: number, layers: RuleLayers | null, teamDeny: number, locked: boolean): number {
  if (base & PERM_BITS.ADMINISTRATOR) return withDependencies(ALL_PERMISSION_BITS & ~teamDeny);
  if (!layers) return withDependencies(base);
  const p = foldRuleLayers(base, layers, teamDeny, locked);
  return p & PERM_BITS.VIEW ? withDependencies(p) : 0;
}

export function resolveObjectPermissions(member: MemberMasks, roles: TeamRole[], entries: RuleEntry[] | null, locked: boolean): number {
  return maskFromLayers(
    basePermissions(member, roles, locked),
    entries && layersFromEntries(member, entries),
    member.permission_deny ?? 0,
    locked,
  );
}

// Mirrors the layer order of resolveObjectPermissions: role allows beat role denies, member rules beat both.
export function hasNarrowerException(
  entries: RuleEntry[], subject: RuleSubject, bit: number, granted: boolean, locked: boolean, members: MemberMasks[],
): boolean {
  if (subject.type === "member") return false;
  const flips = (e: RuleEntry) => ((granted ? e.deny : locked ? 0 : e.allow) & bit) !== 0;
  if (subject.type === "everyone") return entries.some((e) => e.subject_type !== "everyone" && flips(e));
  const inRole = members.filter((m) => m.role_ids.includes(subject.id));
  return entries.some((e) => {
    if (e.subject_type === "member") return inRole.some((m) => m.user_id === e.subject_id) && flips(e);
    return e.subject_type === "role" && e.subject_id !== subject.id && !granted
      && inRole.some((m) => m.role_ids.includes(e.subject_id ?? "")) && flips(e);
  });
}

/** In order: a permission dropped by one entry can drop a later one. Mirrors with_dependencies() in server/src/permissions.rs. */
const REQUIRES: Partial<Record<Permission, Permission>> = {
  VIEW_SECRETS: "CONNECT",
  COPY_SECRETS: "CONNECT",
  EDIT_CONNECTIONS: "VIEW_SECRETS",
  EDIT_IDENTITIES: "VIEW_SECRETS",
  EDIT_KEYS: "VIEW_SECRETS",
};

export const requirementOf = (permission: Permission): Permission | null => REQUIRES[permission] ?? null;

/** The permission `permission` depends on, when a mask lacks it. An Administrator needs no Connect. */
export function unmetRequirement(permission: Permission, mask: number): Permission | null {
  const need = requirementOf(permission);
  if (!need) return null;
  const enough = PERM_BITS[need] | (need === "CONNECT" ? PERM_BITS.ADMINISTRATOR : 0);
  return mask & enough ? null : need;
}

export function withDependencies(p: number): number {
  return (Object.keys(REQUIRES) as Permission[])
    .reduce((mask, permission) => (unmetRequirement(permission, mask) ? mask & ~PERM_BITS[permission] : mask), p);
}

export const EDIT_PERMISSION_OF: Record<TeamObjectType, Permission> = {
  connection: "EDIT_CONNECTIONS",
  port_forwarding_rule: "EDIT_CONNECTIONS",
  snippet: "EDIT_SNIPPETS",
  identity: "EDIT_IDENTITIES",
  key: "EDIT_KEYS",
  folder: "EDIT_FOLDERS",
  snippet_folder: "EDIT_FOLDERS",
};

const CREDENTIAL_ROWS: Permission[] = ["VIEW", "CONNECT", "VIEW_SECRETS", "COPY_SECRETS"];

export const OBJECT_RULE_ROWS: Record<TeamObjectType, Permission[]> = {
  connection: [...CREDENTIAL_ROWS, "EDIT_CONNECTIONS", "MANAGE_ROLES"],
  port_forwarding_rule: [...CREDENTIAL_ROWS, "EDIT_CONNECTIONS", "MANAGE_ROLES"],
  key: [...CREDENTIAL_ROWS, "EDIT_KEYS", "MANAGE_ROLES"],
  identity: [...CREDENTIAL_ROWS, "EDIT_IDENTITIES", "MANAGE_ROLES"],
  snippet: ["VIEW", "EDIT_SNIPPETS", "MANAGE_ROLES"],
  folder: [...CREDENTIAL_ROWS, "EDIT_FOLDERS", "EDIT_CONNECTIONS", "EDIT_KEYS", "EDIT_IDENTITIES", "MANAGE_ROLES"],
  snippet_folder: ["VIEW", "EDIT_FOLDERS", "EDIT_SNIPPETS", "MANAGE_ROLES"],
};

export function isPrimaryOwner(team: { owner_id: string } | undefined, myUserId: string): boolean {
  return !!myUserId && team?.owner_id === myUserId;
}

export function basePermissions(member: Masks, roles: TeamRole[], locked: boolean): number {
  const allow = member.permission_allow ?? 0;
  const deny = member.permission_deny ?? 0;
  const union = member.role_ids.reduce((acc, rid) => {
    const role = roles.find((r) => r.id === rid);
    return !role || (locked && !role.is_builtin) ? acc : acc | role.permissions;
  }, 0);
  return locked ? union & ~deny : (union | allow) & ~deny;
}

export function effectivePermissions(member: Masks, roles: TeamRole[], locked: boolean): number {
  return withDependencies(basePermissions(member, roles, locked));
}

const VAULT_KEY_GATE = PERM_BITS.CONNECT;

export function dropsConnectSource(member: Masks, roles: TeamRole[], next: MemberDraft, locked: boolean): boolean {
  const removesRoleBit = member.role_ids.some((id) =>
    !next.role_ids.includes(id) && ((roles.find((r) => r.id === id)?.permissions ?? 0) & VAULT_KEY_GATE) !== 0);
  const newDeny = (next.deny & ~(member.permission_deny ?? 0) & VAULT_KEY_GATE) !== 0;
  const lostAllow = !locked && (((member.permission_allow ?? 0) & ~next.allow) & VAULT_KEY_GATE) !== 0;
  return removesRoleBit || newDeny || lostAllow;
}

export function lostAccessToLapse(member: Masks, roles: TeamRole[]): boolean {
  return (effectivePermissions(member, roles, false) & VAULT_KEY_GATE) !== 0
    && (effectivePermissions(member, roles, true) & VAULT_KEY_GATE) === 0;
}

export function planLapsedFor(team: (Masks & { owner_tier?: string }) | undefined, roles: TeamRole[]): boolean {
  return !!team && isBusinessLocked(team) && lostAccessToLapse(team, roles);
}

export function canEditConnectionsIn(
  teamId: string,
  myUserId: string,
  s: { teams: Team[]; membersByTeam: Record<string, TeamMember[]>; rolesByTeam: Record<string, TeamRole[]> },
): boolean {
  if (teamId === "personal") return true;
  const member = s.membersByTeam[teamId]?.find((m) => m.user_id === myUserId);
  if (!member || !myUserId) return true;
  const roles = s.rolesByTeam[teamId] ?? [];
  if (roles.length === 0) return true;
  return (effectivePermissions(member, roles, teamLocked(s.teams, teamId)) & PERM_BITS.EDIT_CONNECTIONS) !== 0;
}

/** True if member holds the builtin role with the given name in this team. */
export function hasBuiltinRole(member: TeamMember, roleName: string, roles: TeamRole[]): boolean {
  const target = roles.find((r) => r.is_builtin && r.name === roleName);
  if (!target) return false;
  return member.role_ids.includes(target.id);
}

export type MemberReadOnlyReason = "noManage" | "owner" | "self" | "higherRole" | "notHeld";

/** Lower position = more authority; a role absent from `roles` is skipped. */
function minRolePosition(roleIds: string[], roles: TeamRole[]): number | null {
  return roleIds.reduce<number | null>((min, rid) => {
    const role = roles.find((r) => r.id === rid);
    if (!role) return min;
    return min === null || role.position < min ? role.position : min;
  }, null);
}

/**
 * One section-level reason a member's permission overrides are read-only, first
 * failure wins, in the server's own guardrail order. Mirrors `assign_member_role`'s
 * `(Some(_), None) => Ok(())`: an absent or roleless viewer fails closed, a roleless
 * target passes.
 */
export function resolveMemberReadOnlyReason(params: {
  canManageMembers: boolean;
  isTargetOwner: boolean;
  isMe: boolean;
  viewerRoleIds: string[] | null;
  targetRoleIds: string[];
  teamRoles: TeamRole[];
  offendingBits: number;
}): MemberReadOnlyReason | null {
  if (!params.canManageMembers) return "noManage";
  if (params.isTargetOwner) return "owner";
  if (params.isMe) return "self";
  const viewerMin = params.viewerRoleIds ? minRolePosition(params.viewerRoleIds, params.teamRoles) : null;
  const targetMin = minRolePosition(params.targetRoleIds, params.teamRoles);
  const hierarchyFails = !params.viewerRoleIds || viewerMin === null || (targetMin !== null && viewerMin >= targetMin);
  if (hierarchyFails) return "higherRole";
  if (params.offendingBits !== 0) return "notHeld";
  return null;
}

export function roleChangeBlock(canManageMembers: boolean, isMe: boolean): "noManage" | "self" | null {
  if (!canManageMembers) return "noManage";
  return isMe ? "self" : null;
}

export interface MemberReadOnly {
  kind: MemberReadOnlyReason | null;
  roleBlock: "noManage" | "self" | null;
  offendingBits: number;
  lockedEmpty: boolean;
}

export function memberReadOnly(params: {
  member: TeamMember;
  viewerRoleIds: string[] | null;
  viewerBits: number;
  canManageMembers: boolean;
  isTargetOwner: boolean;
  isMe: boolean;
  teamRoles: TeamRole[];
  locked: boolean;
}): MemberReadOnly {
  const { member, canManageMembers, isMe } = params;
  const allow = member.permission_allow ?? 0;
  const offendingBits = allow & ~params.viewerBits;
  return {
    kind: resolveMemberReadOnlyReason({
      canManageMembers, isMe, offendingBits,
      isTargetOwner: params.isTargetOwner,
      viewerRoleIds: params.viewerRoleIds,
      targetRoleIds: member.role_ids,
      teamRoles: params.teamRoles,
    }),
    roleBlock: roleChangeBlock(canManageMembers, isMe),
    offendingBits,
    lockedEmpty: params.locked && (allow | (member.permission_deny ?? 0)) === 0,
  };
}

/** CREATE_CUSTOM_ROLES is retired but stays editable while set, so a row can still clear it. */
export const isEditablePermission = (permission: Permission, setBits: number): boolean =>
  permission !== "CREATE_CUSTOM_ROLES" || (setBits & PERM_BITS.CREATE_CUSTOM_ROLES) !== 0;

/** A whole-mask notHeld lock still lets the admin clear the very bit that caused it. */
export function overrideRowLocked(reason: MemberReadOnlyReason | null, permission: Permission, offendingBits: number): boolean {
  return reason !== null && (reason !== "notHeld" || (PERM_BITS[permission] & offendingBits) === 0);
}

export interface PermissionSnapshot {
  myUserId: string;
  teams: Team[];
  membersByTeam: Record<string, TeamMember[]>;
  rolesByTeam: Record<string, TeamRole[]>;
  vaults: Vault[];
  objectAccess?: ObjectAccessIndex;
  teamBits?: Record<string, number>;
}

type CanCheck = (permission: Permission, vaultId: string, objectId?: string) => boolean;

/** View and Copy Secrets together: what handing an object's secret out in the clear takes. */
export function missingSecretRights(can: CanCheck, object: { id: string; vault_id?: string | null }): Permission[] {
  return (["VIEW_SECRETS", "COPY_SECRETS"] as const).filter((p) => !can(p, object.vault_id ?? "personal", object.id));
}

export const canCopySecrets = (can: CanCheck, object: { id: string; vault_id?: string }): boolean =>
  missingSecretRights(can, object).length === 0;

/**
 * Pure permission gate. Extracted from usePermissions() so it can be tested
 * without React/stores. Branch order is identical to the prior hook closure.
 * - "personal" and non-team vaults always return true.
 * - Team vaults: OR all assigned role bits and check the requested bit.
 * - With `objectId`, the server's per-object mask when known.
 * - Returns false (pessimistic) when data is not yet loaded.
 */
export function resolveCan(
  snapshot: PermissionSnapshot,
  permission: Permission,
  vaultId: string,
  objectId?: string,
): boolean {
  const vault = vaultById(snapshot.vaults, vaultId);
  if (vault && !vault.teamId) return true;

  const teamId = vault?.teamId ?? vaultId;

  const objectMask = objectId === undefined ? undefined : snapshot.objectAccess?.[teamId]?.[objectId]?.myPermissions;
  if (objectMask !== undefined) return (objectMask & PERM_BITS[permission]) !== 0;

  const teamBits = snapshot.teamBits?.[teamId];
  if (teamBits !== undefined) return (teamBits & PERM_BITS[permission]) !== 0;

  const roles = snapshot.rolesByTeam[teamId] ?? [];
  const members = snapshot.membersByTeam[teamId];
  const locked = teamLocked(snapshot.teams, teamId);

  if (!snapshot.myUserId) return false;

  if (members) {
    const member = members.find((m) => m.user_id === snapshot.myUserId);
    if (!member) return false;
    return (effectivePermissions(member, roles, locked) & PERM_BITS[permission]) !== 0;
  }

  const myTeam = snapshot.teams.find((t) => t.id === teamId);
  if (!myTeam || roles.length === 0) return false;
  return (effectivePermissions(myTeam, roles, locked) & PERM_BITS[permission]) !== 0;
}

/**
 * Human-readable name and description per permission. Lives here, beside the
 * bits, rather than in a component: presentational modules need it, and
 * importing it from a settings screen dragged that screen's whole dependency
 * graph (tauri plugins, i18n) into every consumer.
 */
export const PERM_META: Record<Permission, { label: string; description: string }> = {
  VIEW_SECRETS:           { label: "View secrets",       description: "See passwords and private keys in plain text" },
  COPY_SECRETS:           { label: "Copy secrets",       description: "Copy passwords and keys to clipboard" },
  CONNECT:                { label: "Connect",            description: "Launch SSH connections" },
  EDIT_CONNECTIONS:       { label: "Edit connections",   description: "Create, modify, and delete connections" },
  EDIT_IDENTITIES:        { label: "Edit identities",    description: "Create, modify, and delete SSH identities" },
  EDIT_KEYS:              { label: "Edit keys",          description: "Create, modify, and delete SSH keys" },
  EDIT_SNIPPETS:          { label: "Edit snippets",      description: "Create, modify, and delete command snippets" },
  EDIT_FOLDERS:           { label: "Edit folders",       description: "Manage folder structure" },
  VIEW_AUDIT_LOG:         { label: "View audit log",     description: "Read the activity audit log" },
  INVITE_MEMBERS:         { label: "Invite members",     description: "Invite new members to the vault" },
  MANAGE_MEMBERS:         { label: "Manage members",     description: "Assign roles and remove members" },
  CREATE_CUSTOM_ROLES:    { label: "Manage roles (legacy)", description: "Retired permission — kept for compatibility" },
  MANAGE_ROLES:           { label: "Manage roles",       description: "Create, edit, and delete roles" },
  MANAGE_VAULT:           { label: "Manage vault",       description: "Rename vault and manage vault settings" },
  START_TERMINAL_SESSION: { label: "Start sessions",     description: "Start multiplayer terminal sessions" },
  JOIN_TERMINAL_SESSION:  { label: "Join sessions",      description: "Join existing terminal sessions" },
  VIEW_TERMINAL_SESSIONS: { label: "View sessions",      description: "See active terminal sessions" },
  VIEW:                   { label: "View",               description: "See the object at all" },
  ADMINISTRATOR:          { label: "Administrator",      description: "Every permission on every object; object rules do not apply" },
};

export type PermissionGroupKey = "administration" | "secrets" | "vaultContent" | "team" | "sessions";

/**
 * How the member-permissions list clusters its rows. Every `Permission` must
 * appear in exactly one group — `permissions.test.ts` asserts the partition.
 */
export const PERMISSION_GROUPS: { key: PermissionGroupKey; permissions: Permission[] }[] = [
  { key: "administration", permissions: ["ADMINISTRATOR"] },
  { key: "secrets", permissions: ["VIEW", "VIEW_SECRETS", "COPY_SECRETS", "CONNECT"] },
  { key: "vaultContent", permissions: ["EDIT_CONNECTIONS", "EDIT_IDENTITIES", "EDIT_KEYS", "EDIT_FOLDERS", "EDIT_SNIPPETS"] },
  { key: "team", permissions: ["INVITE_MEMBERS", "MANAGE_MEMBERS", "MANAGE_ROLES", "MANAGE_VAULT", "VIEW_AUDIT_LOG", "CREATE_CUSTOM_ROLES"] },
  { key: "sessions", permissions: ["START_TERMINAL_SESSION", "JOIN_TERMINAL_SESSION", "VIEW_TERMINAL_SESSIONS"] },
];
