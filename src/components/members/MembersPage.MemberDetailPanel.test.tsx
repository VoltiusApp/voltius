import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import type { TeamMember, TeamRole } from "@/stores/teamStore";
import { PERM_BITS, effectivePermissions } from "@/services/permissions";
import { PreviewContentScope } from "@/hooks/previewScope";
import { startPreview, stopPreview } from "@/test/preview";

const h = vi.hoisted(() => ({
  assign: vi.fn(),
  remove: vi.fn(),
  removeMember: vi.fn(),
  addMemberById: vi.fn(),
  loadMembers: vi.fn(),
  push: vi.fn(),
  setPerms: vi.fn(),
  rotate: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/components/shared/Panel", () => ({
  PanelShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PanelHeader: ({ subtitle }: { subtitle?: React.ReactNode }) => <div>{subtitle}</div>,
  FormSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PanelHeaderIconButton: () => null,
}));
vi.mock("@/components/members/panels/RolesPanel", () => ({
  RoleModal: () => null,
  PERM_META: {},
  TeamRolesPanel: () => null,
}));
vi.mock("@/stores/teamStore", () => {
  const state = {
    membersByTeam: {} as Record<string, TeamMember[]>,
    rolesByTeam: {} as Record<string, TeamRole[]>,
    teams: [] as { id: string; owner_id: string }[],
    assignMemberRole: h.assign,
    removeMemberRole: h.remove,
    removeMember: h.removeMember,
    addMemberById: h.addMemberById,
    loadMembers: h.loadMembers,
    setMemberPermissions: h.setPerms,
  };
  const useTeamStore = Object.assign(
    (sel: (s: typeof state) => unknown) => sel(state),
    { getState: () => state },
  );
  return { useTeamStore };
});
// teamOffboarding reads i18n directly rather than through react-i18next, so the
// label assertions below need the key back, not the English string.
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/stores/historyStore", () => ({
  useHistoryStore: Object.assign(
    (sel: (s: { push: typeof h.push }) => unknown) => sel({ push: h.push }),
    { getState: () => ({ push: h.push }) },
  ),
}));
vi.mock("@/services/teamActionFeedback", () => ({
  runTeamAction: async (o: { run: () => Promise<unknown> }) => o.run(),
}));
vi.mock("@/services/teamKeyRotation", () => ({
  checkAndRotateTeamKey: (...a: unknown[]) => h.rotate(...a),
}));

const gate = vi.hoisted(() => ({ losesVaultKey: vi.fn(), capable: { value: false } }));
vi.mock("@/services/permissionPreview", () => ({ losesVaultKey: (...a: unknown[]) => gate.losesVaultKey(...a) }));
vi.mock("@/services/serverCapabilities", async (orig) => ({
  ...(await orig<typeof import("@/services/serverCapabilities")>()),
  getServerCapability: () => gate.capable.value,
}));

const lock = vi.hoisted(() => ({ value: { locked: false, isOwner: true } }));
const held = vi.hoisted(() => ({ value: 0 }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast: toast }));
vi.mock("@/hooks/useBusinessLock", () => ({ useBusinessLock: () => lock.value }));
vi.mock("@/services/billingCheckout", () => ({ openBillingCheckout: vi.fn() }));

vi.mock("@/hooks/usePermission", async (orig) => ({
  ...(await orig<typeof import("@/hooks/usePermission")>()),
  useOwnPermissions: () => () => true,
  useHeldPermissionBits: () => held.value,
}));

import { MemberDetailPanel } from "./panels/MemberDetailPanel";
import { useTeamStore } from "@/stores/teamStore";

const mockStore = useTeamStore.getState() as unknown as {
  membersByTeam: Record<string, TeamMember[]>;
  rolesByTeam: Record<string, TeamRole[]>;
};

const baseMember: TeamMember = {
  team_id: "t1",
  user_id: "u1",
  invited_by_display_name: null,
  joined_at: "2024-01-01T00:00:00Z",
  handle: "amber-lynx-4410",
  public_key: "pk",
  role_ids: ["r-mem"],
};

const teamRoles: TeamRole[] = [
  { id: "r-owner", team_id: "t1", name: "owner", is_builtin: true, permissions: 0, position: 0, created_at: "" },
  { id: "r-mem", team_id: "t1", name: "member", is_builtin: true, permissions: 0, position: 1, created_at: "" },
  { id: "r-ed", team_id: "t1", name: "editor", is_builtin: false, permissions: 0, position: 2, created_at: "" },
];

const baseProps = {
  member: baseMember,
  isMe: false,
  teamId: "t1",
  teamRoles,
  canManageMembers: true,
  isTargetOwner: false,
  canNameMembers: false,
  onClose: vi.fn(),
  onUpdated: vi.fn(),
};

beforeEach(() => {
  Object.values(h).forEach((m) => m.mockReset());
  gate.losesVaultKey.mockReset();
  gate.capable.value = false;
  h.assign.mockResolvedValue(undefined);
  h.remove.mockResolvedValue(undefined);
  h.removeMember.mockResolvedValue(undefined);
  h.addMemberById.mockResolvedValue(undefined);
  h.loadMembers.mockResolvedValue(undefined);
  h.setPerms.mockResolvedValue(undefined);
  h.rotate.mockResolvedValue(undefined);
  mockStore.membersByTeam = {};
  mockStore.rolesByTeam = { t1: teamRoles };
  lock.value = { locked: false, isOwner: true };
  held.value = 0;
  baseProps.onClose = vi.fn();
  baseProps.onUpdated = vi.fn();
});
afterEach(() => cleanup());

const expectGreyed = (name: string, reason = "members.permissions.youLack") => {
  const button = screen.getByRole("button", { name }) as HTMLButtonElement;
  expect(button.disabled, name).toBe(true);
  expect(button.title, name).toBe(reason);
};

test("canManageMembers=false: role-toggle and remove buttons are greyed with a reason", () => {
  render(<MemberDetailPanel {...baseProps} canManageMembers={false} />);
  expectGreyed("members.roleName.editor", "members.permissions.readOnlyNoManage");
  expectGreyed("members.roleName.member", "members.permissions.readOnlyNoManage");
  expectGreyed("members.removeFromTeam");
});

test("a name field the subject cannot edit stays visible, read-only, with the reason", () => {
  render(<MemberDetailPanel {...baseProps} canNameMembers={false} namingSupported />);
  const input = screen.getByLabelText("members.detail.nameLabel") as HTMLInputElement;
  expect(input.readOnly).toBe(true);
  expect(input.title).toBe("members.permissions.youLack");
});

test("a name field is read-only while previewing and refuses once per focus, not per keystroke", async () => {
  toast.mockReset();
  startPreview();
  render(<PreviewContentScope><MemberDetailPanel {...baseProps} canNameMembers namingSupported /></PreviewContentScope>);
  const input = screen.getByLabelText("members.detail.nameLabel") as HTMLInputElement;
  expect(input.readOnly).toBe(true);
  fireEvent.focus(input);
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  fireEvent.change(input, { target: { value: "x" } });
  await new Promise((r) => setTimeout(r, 20));
  expect(toast).toHaveBeenCalledTimes(1);
  stopPreview();
});

test("isMe=true: role-toggle buttons are greyed even though canManageMembers=true", () => {
  render(<MemberDetailPanel {...baseProps} isMe={true} />);
  expectGreyed("members.roleName.editor", "members.permissions.readOnlySelf");
  expectGreyed("members.roleName.member", "members.permissions.readOnlySelf");
  expectGreyed("members.newRole", "members.permissions.readOnlySelf");
});

// The JSX filters `r.is_builtin && r.name === "owner"` out of the toggle list entirely
// (MembersPage.tsx ~line 528), for every viewer, independent of isTargetOwner/canManageMembers.
// That means the "owner" toggle is never rendered, so handleToggleRole's
// cannotRemoveOwnerRole guard is unreachable via the UI as currently written — there is no
// button to click that would exercise it. We assert the (real, reachable) guarantee that
// actually protects the owner role here: it never renders as a toggle, for anyone.
test("isTargetOwner=true with owner role: remove button greyed; owner role never renders as a toggle", () => {
  const ownerMember = { ...baseMember, role_ids: ["r-owner"] };
  render(<MemberDetailPanel {...baseProps} member={ownerMember} isTargetOwner={true} />);
  expectGreyed("members.removeFromTeam");
  expect(screen.queryByRole("button", { name: "members.roleName.owner" })).toBeNull();
  expect(h.remove).not.toHaveBeenCalled();
});

test("assign path: click editor toggle when member lacks it", async () => {
  render(<MemberDetailPanel {...baseProps} />);
  fireEvent.click(screen.getByRole("button", { name: "members.roleName.editor" }));
  await waitFor(() => expect(baseProps.onUpdated).toHaveBeenCalled());
  expect(h.assign).toHaveBeenCalledWith("t1", "u1", "r-ed");
  expect(h.remove).not.toHaveBeenCalled();
  expect(h.push).toHaveBeenCalledWith(expect.objectContaining({ label: "members.history.assignRole" }));
});

test("remove-role path: click member toggle when member has it", async () => {
  render(<MemberDetailPanel {...baseProps} />);
  fireEvent.click(screen.getByRole("button", { name: "members.roleName.member" }));
  await waitFor(() => expect(baseProps.onUpdated).toHaveBeenCalled());
  expect(h.remove).toHaveBeenCalledWith("t1", "u1", "r-mem");
  expect(h.assign).not.toHaveBeenCalled();
  expect(h.push).toHaveBeenCalledWith(expect.objectContaining({ label: "members.history.removeRole" }));
});

test("remove-member confirms in a dialog before removing", async () => {
  render(<MemberDetailPanel {...baseProps} />);
  fireEvent.click(screen.getByRole("button", { name: "members.removeFromTeam" }));
  expect(h.removeMember).not.toHaveBeenCalled();
  expect(await screen.findByText("members.offboarding.removeTitle")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "members.offboarding.removeConfirm" }));
  await waitFor(() => expect(baseProps.onUpdated).toHaveBeenCalled());
  expect(h.removeMember).toHaveBeenCalledWith("t1", "u1");
  expect(baseProps.onClose).toHaveBeenCalled();
  expect(h.push).toHaveBeenCalledWith(expect.objectContaining({ label: "members.history.remove" }));
});

test("cancelling the removal dialog removes nobody", async () => {
  render(<MemberDetailPanel {...baseProps} />);
  fireEvent.click(screen.getByRole("button", { name: "members.removeFromTeam" }));

  fireEvent.click(await screen.findByRole("button", { name: "common.action.cancel" }));

  expect(h.removeMember).not.toHaveBeenCalled();
  expect(h.push).not.toHaveBeenCalled();
});

test("offers Leave team to yourself instead of Remove", () => {
  render(<MemberDetailPanel {...baseProps} isMe member={{ ...baseMember, user_id: "me" }} />);

  expect(screen.getByRole("button", { name: "members.leaveTeam" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "members.removeFromTeam" })).toBeNull();
});

test("does not offer Leave team to the owner", () => {
  // The server rejects an owner removing themselves, so offering it would lie.
  render(
    <MemberDetailPanel {...baseProps} isMe isTargetOwner member={{ ...baseMember, user_id: "me" }} />,
  );

  expect(screen.queryByRole("button", { name: "members.leaveTeam" })).toBeNull();
});

test("remove undo closure: re-invites with the member's builtin role, then reloads", async () => {
  render(<MemberDetailPanel {...baseProps} />);
  fireEvent.click(screen.getByRole("button", { name: "members.removeFromTeam" }));
  fireEvent.click(await screen.findByRole("button", { name: "members.offboarding.removeConfirm" }));
  await waitFor(() => expect(h.push).toHaveBeenCalled());

  const entry = h.push.mock.calls[0][0] as { undo: () => Promise<void> };
  await entry.undo();

  expect(h.addMemberById).toHaveBeenCalledWith("t1", "u1", "member");
  expect(h.assign).not.toHaveBeenCalled();
  expect(h.loadMembers).toHaveBeenCalledWith("t1");
  expect(h.addMemberById.mock.invocationCallOrder[0]).toBeLessThan(h.loadMembers.mock.invocationCallOrder[0]);
});

// ── Permission overrides ──────────────────────────────────────────────────

const viewerRole: TeamRole = {
  id: "r-viewer", team_id: "t1", name: "viewer-role", is_builtin: false,
  permissions: PERM_BITS.MANAGE_MEMBERS, position: 0, created_at: "",
};
const targetRole: TeamRole = {
  id: "r-target", team_id: "t1", name: "target-role", is_builtin: false,
  permissions: 0, position: 2, created_at: "",
};
const highRole: TeamRole = {
  id: "r-high", team_id: "t1", name: "high-role", is_builtin: false,
  permissions: 0, position: 0, created_at: "",
};

const viewerMember: TeamMember = {
  team_id: "t1", user_id: "uviewer", handle: "me", public_key: "k",
  invited_by_display_name: null, joined_at: "2024-01-01T00:00:00Z",
  role_ids: ["r-viewer"], permission_allow: 0, permission_deny: 0,
};

const targetMember: TeamMember = {
  team_id: "t1", user_id: "u2", handle: "alice", public_key: "k",
  invited_by_display_name: null, joined_at: "2024-01-01T00:00:00Z",
  role_ids: ["r-target"], permission_allow: 0, permission_deny: 0,
};

function clearRules() {
  fireEvent.click(screen.getByText("shared.businessLock.removeOverrides"));
  fireEvent.click(screen.getByText("shared.businessLock.confirmClear"));
}

function permProps(overrides: Partial<{
  member: TeamMember; isMe: boolean; teamRoles: TeamRole[];
  canManageMembers: boolean; isTargetOwner: boolean; viewer: TeamMember;
  onUpdated: () => void;
}> = {}) {
  const props = {
    member: targetMember,
    isMe: false,
    teamId: "t1",
    teamRoles: [viewerRole, targetRole],
    canManageMembers: true,
    canNameMembers: false,
    isTargetOwner: false,
    viewer: viewerMember,
    onClose: vi.fn(),
    onUpdated: vi.fn(),
    ...overrides,
  };
  held.value = props.viewer ? effectivePermissions(props.viewer, props.teamRoles, lock.value.locked) : 0;
  return props;
}

test("permission overrides: renders one row per permission and sends the new masks", async () => {
  render(<MemberDetailPanel {...permProps()} />);

  expect(screen.getAllByRole("radiogroup")).toHaveLength(18);

  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));

  await waitFor(() =>
    expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, PERM_BITS.EDIT_SNIPPETS),
  );

  mockStore.membersByTeam = { t1: [targetMember] };

  const entry = h.push.mock.calls[0][0] as { undo: () => Promise<void> };
  await entry.undo();
  expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, 0);
});

test("permission overrides: the filter narrows visible rows and hides empty groups", () => {
  render(<MemberDetailPanel {...permProps()} />);

  expect(screen.getAllByRole("radiogroup")).toHaveLength(18);

  fireEvent.change(screen.getByPlaceholderText("members.permissions.filterPlaceholder"), {
    target: { value: "secrets" },
  });

  const rows = screen.getAllByRole("radiogroup");
  expect(rows).toHaveLength(2);
  expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual([
    "members.permission.VIEW_SECRETS",
    "members.permission.COPY_SECRETS",
  ]);
  expect(screen.queryByText("members.permissions.group.sessions")).toBeNull();
});

test("permission overrides: a filter matching nothing shows the no-results copy", () => {
  render(<MemberDetailPanel {...permProps()} />);

  fireEvent.change(screen.getByPlaceholderText("members.permissions.filterPlaceholder"), {
    target: { value: "nothing-matches-this" },
  });

  expect(screen.queryAllByRole("radiogroup")).toHaveLength(0);
  expect(screen.getByText("common.state.noResults")).toBeTruthy();
});

test("permission overrides: undo throws instead of writing empty masks when the member is gone from the store", async () => {
  render(<MemberDetailPanel {...permProps()} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));
  await waitFor(() =>
    expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, PERM_BITS.EDIT_SNIPPETS),
  );

  const entry = h.push.mock.calls[0][0] as { undo: () => Promise<void> };
  expect(() => entry.undo()).toThrow();
});

// An older server omits both mask fields entirely; every row would otherwise
// render live and 404 on click.
test("no permissions section at all when the server serves neither mask", () => {
  const legacy = { ...targetMember };
  delete legacy.permission_allow;
  delete legacy.permission_deny;
  render(<MemberDetailPanel {...permProps({ member: legacy })} />);

  expect(screen.queryAllByRole("radiogroup")).toHaveLength(0);
  expect(screen.queryByText("members.permissions.title")).toBeNull();
});

test("undo re-reads the masks so a concurrent change survives the full replace", async () => {
  render(<MemberDetailPanel {...permProps()} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));
  await waitFor(() =>
    expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, PERM_BITS.EDIT_SNIPPETS),
  );

  mockStore.membersByTeam = {
    t1: [{ ...targetMember, permission_deny: PERM_BITS.EDIT_SNIPPETS | PERM_BITS.CONNECT }],
  };

  const entry = h.push.mock.calls[0][0] as { undo: () => Promise<void> };
  await entry.undo();

  expect(h.setPerms).toHaveBeenLastCalledWith("t1", "u2", 0, PERM_BITS.CONNECT);
});

// CREATE_CUSTOM_ROLES is retired and normally hidden, but it is inside the
// server's ALL_PERMISSIONS, so a mask carrying it must stay clearable.
test("a retired bit set in a mask renders an enabled row that can clear it", async () => {
  const member = { ...targetMember, permission_allow: PERM_BITS.CREATE_CUSTOM_ROLES };
  render(<MemberDetailPanel {...permProps({ member })} />);

  expect(screen.getByText("members.permissions.readOnlyNotHeld")).toBeTruthy();
  const row = screen.getByRole("radiogroup", { name: "members.permission.CREATE_CUSTOM_ROLES" });
  expect((within(row).getByRole("radio", { name: /inherit/i }) as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(within(row).getByRole("radio", { name: /inherit/i }));

  await waitFor(() => expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, 0));
});

test("the retired bit renders no row when neither mask carries it", () => {
  render(<MemberDetailPanel {...permProps()} />);

  expect(screen.queryByRole("radiogroup", { name: "members.permission.CREATE_CUSTOM_ROLES" })).toBeNull();
});

test("a notHeld lock enables exactly the offending row, not the others", async () => {
  const member = { ...targetMember, permission_allow: PERM_BITS.CONNECT };
  render(<MemberDetailPanel {...permProps({ member })} />);

  const connectRow = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  expect((within(connectRow).getByRole("radio", { name: /allow/i }) as HTMLButtonElement).disabled).toBe(false);
  expect((within(connectRow).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(false);

  const otherRow = screen.getByRole("radiogroup", { name: "members.permission.EDIT_FOLDERS" });
  expect((within(otherRow).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(within(connectRow).getByRole("radio", { name: /inherit/i }));

  // Clearing the member's only source of CONNECT crosses the vault key gate,
  // so this routes through the confirmation dialog before writing.
  fireEvent.click(await screen.findByRole("button", { name: "members.revokeKeyAccess.confirm" }));

  await waitFor(() =>
    expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, 0),
  );
});

test.each([
  {
    label: "no manage-members permission",
    key: "members.permissions.readOnlyNoManage",
    overrides: { canManageMembers: false },
  },
  {
    label: "target is an owner",
    key: "members.permissions.readOnlyOwner",
    overrides: { isTargetOwner: true },
  },
  {
    label: "target is the viewer themselves",
    key: "members.permissions.readOnlySelf",
    overrides: { isMe: true },
  },
  {
    label: "target holds a role at or above the viewer's",
    key: "members.permissions.readOnlyHigherRole",
    overrides: { member: { ...targetMember, role_ids: ["r-high"] }, teamRoles: [viewerRole, highRole] },
  },
  {
    label: "target already carries an allow bit the viewer lacks",
    key: "members.permissions.readOnlyNotHeld",
    overrides: { member: { ...targetMember, permission_allow: PERM_BITS.CONNECT } },
  },
])("read-only reason: $label", ({ overrides, key }) => {
  render(<MemberDetailPanel {...permProps(overrides)} />);

  expect(screen.getByText(key)).toBeTruthy();
  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_FOLDERS" });
  expect((within(row).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(true);
});

test("hierarchy: a roleless target is not read-only", () => {
  render(<MemberDetailPanel {...permProps({ member: { ...targetMember, role_ids: [] } })} />);

  expect(screen.queryByText("members.permissions.readOnlyHigherRole")).toBeNull();
  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_FOLDERS" });
  expect((within(row).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(false);
});

// The hierarchy check must fail CLOSED (read-only) when the viewer side of the
// comparison cannot be resolved at all, not just when it loses the comparison.
test.each([
  {
    label: "viewer is undefined",
    overrides: { viewer: undefined },
  },
  {
    label: "viewer holds no resolvable role",
    overrides: { viewer: { ...viewerMember, role_ids: [] } },
  },
])("hierarchy fails closed when $label", ({ overrides }) => {
  render(<MemberDetailPanel {...permProps(overrides)} />);

  expect(screen.getByText("members.permissions.readOnlyHigherRole")).toBeTruthy();
  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_FOLDERS" });
  expect((within(row).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(true);
});

test("choosing allow on a bit the viewer lacks sends no request", async () => {
  render(<MemberDetailPanel {...permProps()} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  fireEvent.click(within(row).getByRole("radio", { name: /allow/i }));

  expect(await screen.findByText("members.permissions.readOnlyNotHeld")).toBeTruthy();
  expect(h.setPerms).not.toHaveBeenCalled();
});

// ── Vault key gate confirmation ────────────────────────────────────────────

const keyRole: TeamRole = {
  id: "r-key", team_id: "t1", name: "key-role", is_builtin: false,
  permissions: PERM_BITS.CONNECT, position: 2, created_at: "",
};
const keyMember: TeamMember = { ...targetMember, role_ids: ["r-key"] };

test("a gate-crossing change opens the dialog and writes nothing yet", async () => {
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));

  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
  expect(h.setPerms).not.toHaveBeenCalled();
});

test("every row is inert while the revoke dialog is open", async () => {
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));
  await screen.findByText("members.revokeKeyAccess.title");

  const otherRow = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" });
  expect((within(otherRow).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(true);
});

test("confirming the dialog writes, then kicks rotation after the write resolves", async () => {
  let resolveSet: () => void = () => {};
  h.setPerms.mockImplementation(() => new Promise<void>((resolve) => { resolveSet = resolve; }));

  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));
  fireEvent.click(await screen.findByRole("button", { name: "members.revokeKeyAccess.confirm" }));

  await waitFor(() =>
    expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, PERM_BITS.CONNECT),
  );
  expect(h.rotate).not.toHaveBeenCalled();

  resolveSet();
  await waitFor(() => expect(h.rotate).toHaveBeenCalledWith("t1"));
});

test("cancelling the dialog writes nothing and rotates nothing", async () => {
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));
  fireEvent.click(await screen.findByRole("button", { name: "common.action.cancel" }));

  expect(screen.queryByText("members.revokeKeyAccess.title")).toBeNull();
  expect(h.setPerms).not.toHaveBeenCalled();
  expect(h.rotate).not.toHaveBeenCalled();
});

test("a non-crossing change writes immediately with no dialog and no rotation", async () => {
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));

  await waitFor(() =>
    expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, PERM_BITS.EDIT_SNIPPETS),
  );
  expect(screen.queryByText("members.revokeKeyAccess.title")).toBeNull();
  expect(h.rotate).not.toHaveBeenCalled();
});

test("a rejected write after confirming does not rotate", async () => {
  h.setPerms.mockRejectedValueOnce(new Error("boom"));
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  fireEvent.click(within(row).getByRole("radio", { name: /deny/i }));
  fireEvent.click(await screen.findByRole("button", { name: "members.revokeKeyAccess.confirm" }));

  expect(await screen.findByText("boom")).toBeTruthy();
  expect(h.rotate).not.toHaveBeenCalled();
});

test("clearing an allow grant crosses the gate too", async () => {
  const rolelessMember = {
    ...targetMember, role_ids: [], permission_allow: PERM_BITS.CONNECT, permission_deny: 0,
  };
  render(<MemberDetailPanel {...permProps({ member: rolelessMember })} />);

  const row = screen.getByRole("radiogroup", { name: "members.permission.CONNECT" });
  fireEvent.click(within(row).getByRole("radio", { name: /inherit/i }));

  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
  expect(h.setPerms).not.toHaveBeenCalled();
});

test("a write in flight disables the other rows too", async () => {
  let resolveSet: () => void = () => {};
  h.setPerms.mockImplementation(() => new Promise<void>((resolve) => { resolveSet = resolve; }));

  render(<MemberDetailPanel {...permProps()} />);
  const row1 = screen.getByRole("radiogroup", { name: "members.permission.EDIT_FOLDERS" });
  const row2 = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" });

  fireEvent.click(within(row1).getByRole("radio", { name: /deny/i }));

  await waitFor(() =>
    expect((within(row2).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(true),
  );

  resolveSet();
  await waitFor(() =>
    expect((within(row2).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(false),
  );
});

test("locked: override rows are disabled and Clear writes 0/0 without an undo entry", async () => {
  lock.value = { locked: true, isOwner: true };
  const denied = { ...targetMember, permission_deny: PERM_BITS.EDIT_SNIPPETS };
  render(<MemberDetailPanel {...permProps({ member: denied })} />);
  const row = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" });
  expect((within(row).getByRole("radio", { name: /deny/i }) as HTMLButtonElement).disabled).toBe(true);

  clearRules();

  await waitFor(() => expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, 0));
  expect(h.push).not.toHaveBeenCalled();
});

test("locked: a custom role is not credited as a source", () => {
  lock.value = { locked: true, isOwner: true };
  const denied = { ...targetMember, permission_deny: PERM_BITS.VIEW_AUDIT_LOG };
  render(<MemberDetailPanel {...permProps({ member: denied, teamRoles: [viewerRole, { ...targetRole, permissions: PERM_BITS.EDIT_SNIPPETS }] })} />);
  const text = screen.getByRole("radiogroup", { name: "members.permission.EDIT_SNIPPETS" }).parentElement!.textContent;
  expect(text).toContain("members.permissions.notGranted");
  expect(text).toContain("members.permissions.effectiveDenied");
});

test("locked: no Clear when the viewer may not edit this member", () => {
  lock.value = { locked: true, isOwner: false };
  const denied = { ...targetMember, permission_deny: PERM_BITS.EDIT_SNIPPETS };
  render(<MemberDetailPanel {...permProps({ member: denied, canManageMembers: false })} />);
  expect(screen.getByText("shared.businessLock.memberLapsed")).toBeTruthy();
  expect(screen.queryByText("shared.businessLock.removeOverrides")).toBeNull();
});

test("locked: New role hidden; a custom role cannot be added, a held builtin can still be toggled", () => {
  lock.value = { locked: true, isOwner: true };
  render(<MemberDetailPanel {...baseProps} />);
  expect(screen.queryByText("members.newRole")).toBeNull();
  expect((screen.getByRole("button", { name: "members.roleName.editor" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "members.roleName.member" }) as HTMLButtonElement).disabled).toBe(false);
});

const gateViewerRole: TeamRole = { ...viewerRole, is_builtin: true, permissions: PERM_BITS.MANAGE_MEMBERS | PERM_BITS.CONNECT };
const gateClearProps = () => permProps({
  member: { ...targetMember, role_ids: [], permission_allow: PERM_BITS.CONNECT },
  teamRoles: [gateViewerRole, targetRole],
});

test("locked: a Clear never crosses the vault key gate, so it writes 0/0 with no dialog and no rotation", async () => {
  lock.value = { locked: true, isOwner: true };
  render(<MemberDetailPanel {...gateClearProps()} />);

  clearRules();

  await waitFor(() => expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, 0));
  expect(screen.queryByText("members.revokeKeyAccess.title")).toBeNull();
  expect(h.rotate).not.toHaveBeenCalled();
});

test("locked member without overrides: one line, no Clear, no permission rows", () => {
  lock.value = { locked: true, isOwner: true };
  render(<MemberDetailPanel {...permProps()} />);
  expect(screen.getByText("shared.businessLock.memberLine")).toBeTruthy();
  expect(screen.queryByText("shared.businessLock.removeOverrides")).toBeNull();
  expect(screen.queryByText("members.permissions.filterPlaceholder")).toBeNull();
  expect(screen.queryAllByRole("radiogroup")).toHaveLength(0);
});

test("Invited by shows the inviter's member name from the roster", () => {
  const inviter: TeamMember = { ...baseMember, user_id: "u9", handle: "quiet-otter-1", member_name: "Jan" };
  mockStore.membersByTeam = { t1: [inviter] };
  render(<MemberDetailPanel {...baseProps} member={{ ...baseMember, invited_by_display_name: "quiet-otter-1" }} />);
  expect(screen.getByText("Jan")).toBeTruthy();
  expect(screen.queryByText("quiet-otter-1")).toBeNull();
});

const serverGateProps = () => {
  gate.capable.value = true;
  return permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] });
};
const denyRow = (perm: string) =>
  within(screen.getByRole("radiogroup", { name: `members.permission.${perm}` })).getByRole("radio", { name: /deny/i });

test("warns_when_the_server_says_the_key_is_lost", async () => {
  gate.losesVaultKey.mockResolvedValue(true);
  render(<MemberDetailPanel {...serverGateProps()} />);
  fireEvent.click(denyRow("EDIT_SNIPPETS"));

  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
  expect(gate.losesVaultKey).toHaveBeenCalledWith("t1", "u2", { role_ids: ["r-key"], allow: 0, deny: PERM_BITS.EDIT_SNIPPETS });
  expect(h.setPerms).not.toHaveBeenCalled();
});

test("no_warning_when_an_object_rule_keeps_connect", async () => {
  gate.losesVaultKey.mockResolvedValue(false);
  render(<MemberDetailPanel {...serverGateProps()} />);
  fireEvent.click(denyRow("CONNECT"));

  await waitFor(() => expect(h.setPerms).toHaveBeenCalledWith("t1", "u2", 0, PERM_BITS.CONNECT));
  expect(screen.queryByText("members.revokeKeyAccess.title")).toBeNull();
  expect(h.rotate).not.toHaveBeenCalled();
});

test("warns_on_removing_a_role_that_carried_connect", async () => {
  gate.capable.value = true;
  gate.losesVaultKey.mockResolvedValue(true);
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);
  fireEvent.click(screen.getByRole("button", { name: "key-role" }));

  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
  expect(gate.losesVaultKey).toHaveBeenCalledWith("t1", "u2", { role_ids: [], allow: 0, deny: 0 });
  expect(h.remove).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "members.revokeKeyAccess.confirm" }));
  await waitFor(() => expect(h.remove).toHaveBeenCalledWith("t1", "u2", "r-key"));
  await waitFor(() => expect(h.rotate).toHaveBeenCalledWith("t1"));
});

test("falls_back_to_a_connect_check_when_the_server_is_too_old", async () => {
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, keyRole] })} />);
  fireEvent.click(screen.getByRole("button", { name: "key-role" }));

  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
  expect(gate.losesVaultKey).not.toHaveBeenCalled();
});

test("falls back to the connect check when the server call fails", async () => {
  gate.losesVaultKey.mockRejectedValue(new Error("5xx"));
  render(<MemberDetailPanel {...serverGateProps()} />);
  fireEvent.click(denyRow("CONNECT"));
  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
});

test("locked with an old server: removing a CONNECT-carrying role still warns", async () => {
  lock.value = { locked: true, isOwner: true };
  const builtinKey = { ...keyRole, is_builtin: true };
  render(<MemberDetailPanel {...permProps({ member: keyMember, teamRoles: [viewerRole, builtinKey] })} />);
  fireEvent.click(screen.getByRole("button", { name: "key-role" }));

  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
  expect(h.remove).not.toHaveBeenCalled();
});

test("clearing overrides asks the server and warns when the key is lost", async () => {
  gate.capable.value = true;
  gate.losesVaultKey.mockResolvedValue(true);
  lock.value = { locked: true, isOwner: true };
  render(<MemberDetailPanel {...gateClearProps()} />);
  clearRules();

  expect(await screen.findByText("members.revokeKeyAccess.title")).toBeTruthy();
  expect(gate.losesVaultKey).toHaveBeenCalledWith("t1", "u2", { role_ids: [], allow: 0, deny: 0 });
  expect(h.setPerms).not.toHaveBeenCalled();
});
