import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import type { TeamRole } from "@/stores/teamStore";
import membersEn from "@/i18n/locales/en/members.json";

const h = vi.hoisted(() => ({
  searchUsers: vi.fn(),
  inviteUserWithRoles: vi.fn(),
  inviteByEmailAddress: vi.fn(),
  assign: vi.fn(),
  loadTeams: vi.fn(async () => {}),
  reload: vi.fn(),
  getMyHandle: vi.fn(async () => "merry-quartz-2597"),
  t: vi.fn((k: string) => k),
  usedSeats: 2,
  effectiveSeats: 3 as number | null,
  billingEnabled: true,
  multiOwner: true,
  myRoleIds: ["r-owner"] as string[],
  teams: [{ id: "t1", owner_id: "me" }] as Array<Record<string, unknown>>,
}));

// Looks up the real English copy so the interpolating t below reproduces what
// i18next actually does: substitute {{vars}} into the resource string.
function lookup(key: string): string {
  const value = key
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], membersEn);
  return typeof value === "string" ? value : key;
}
function interpolatingT(k: string, vars?: Record<string, unknown>): string {
  const template = lookup(k);
  return vars
    ? Object.entries(vars).reduce((s, [key, v]) => s.replace(new RegExp(`{{${key}}}`, "g"), String(v)), template)
    : template;
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: h.t }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/components/shared/Panel", () => ({
  PanelShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PanelHeader: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  PanelHeaderIconButton: () => null,
  FormSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/services/teamService", () => ({
  searchUsers: h.searchUsers,
  getMyUserId: vi.fn(),
  revokePendingInvitation: vi.fn(),
}));
// Keep the real `inviteFailureReason` (the URL-classification logic under test);
// only the network calls themselves are stubbed.
vi.mock("@/services/vaultShare", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/vaultShare")>();
  return { ...actual, inviteUserWithRoles: h.inviteUserWithRoles, inviteByEmailAddress: h.inviteByEmailAddress };
});
vi.mock("@/services/account", () => ({ getMyHandle: h.getMyHandle }));
vi.mock("@/services/teamActionFeedback", () => ({
  runTeamAction: async (o: { run: () => Promise<unknown> }) => o.run(),
}));
vi.mock("@/stores/teamStore", () => {
  const state = {
    assignMemberRole: h.assign,
    loadTeams: h.loadTeams,
    get teams() { return h.teams; },
    get membersByTeam() { return { t1: [{ user_id: "me", role_ids: h.myRoleIds }] }; },
  };
  const useTeamStore = Object.assign(
    (sel: (s: typeof state) => unknown) => sel(state),
    { getState: () => state },
  );
  return { useTeamStore };
});
vi.mock("@/stores/subscriptionStore", () => ({
  useSubscriptionStore: Object.assign(
    (sel?: (s: object) => unknown) => {
      const state = { usedSeats: h.usedSeats, effectiveSeats: h.effectiveSeats, totalSeats: 3, ownsTeamsPlan: true, load: h.reload };
      return sel ? sel(state) : state;
    },
    { getState: () => ({ load: h.reload, usedSeats: h.usedSeats, effectiveSeats: h.effectiveSeats }) },
  ),
}));
vi.mock("@/services/serverCapabilities", () => ({
  useServerBillingEnabled: () => h.billingEnabled,
  useServerMultiOwner: () => h.multiOwner,
}));
vi.mock("@/hooks/useMyUserId", () => ({ useMyUserId: () => "me" }));
vi.mock("@/components/settings/BuySeatsModal", () => ({
  default: ({
    pendingUser,
    pendingRole,
    pendingRoleIds,
    onSuccess,
  }: {
    pendingUser: { user_id: string } | null;
    pendingRole: string;
    pendingRoleIds?: string[];
    onSuccess: () => void;
  }) => (
    <div data-testid="buy-seats-modal" data-pending-user={pendingUser?.user_id ?? "none"} data-role={pendingRole} data-role-ids={pendingRoleIds?.join(",")}>
      <button data-testid="buy-seats-success" onClick={onSuccess}>ok</button>
    </div>
  ),
}));

import { InvitePanel } from "./panels/InvitePanel";
import { useTeamStore } from "@/stores/teamStore";

const teamRoles: TeamRole[] = [
  { id: "r-owner", team_id: "t1", name: "owner", is_builtin: true, permissions: 0, position: 0, created_at: "" },
  { id: "r-mem", team_id: "t1", name: "member", is_builtin: true, permissions: 0, position: 1, created_at: "" },
];

const baseProps = {
  teamId: "t1",
  existingIds: new Set<string>(),
  teamRoles,
  canNameMembers: false,
  onClose: vi.fn(),
  onMemberAdded: vi.fn(),
};

const inA = { user_id: "inA", handle: "included-alpha-3140", public_key: "pkA" };

beforeEach(() => {
  h.searchUsers.mockReset();
  h.inviteUserWithRoles.mockReset();
  h.inviteByEmailAddress.mockReset();
  h.assign.mockReset();
  h.reload.mockReset().mockResolvedValue(undefined);
  h.t.mockImplementation((k: string) => k);
  h.usedSeats = 2;
  h.effectiveSeats = 3;
  h.billingEnabled = true;
  h.multiOwner = true;
  h.myRoleIds = ["r-owner"];
  h.teams = [{ id: "t1", owner_id: "me" }];
  baseProps.onClose = vi.fn();
  baseProps.onMemberAdded = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Role-based, not placeholder-text-based: some tests switch `t` to a real,
// interpolating implementation, under which the placeholder is real English
// copy rather than the literal key. The panel has exactly one text input.
function getInput() {
  return screen.getByRole("textbox");
}

/** Types a query and advances the 250ms debounce under fake timers, flushing the search promise. */
async function typeAndDebounce(value: string) {
  fireEvent.change(getInput(), { target: { value } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}

test("debounce gate: no search below length 2, exactly one call after 250ms", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  render(<InvitePanel {...baseProps} />);

  fireEvent.change(getInput(), { target: { value: "a" } });
  expect(h.searchUsers).not.toHaveBeenCalled();

  fireEvent.change(getInput(), { target: { value: "ab" } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(h.searchUsers).not.toHaveBeenCalled();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
  expect(h.searchUsers).toHaveBeenCalledTimes(1);
  expect(h.searchUsers).toHaveBeenCalledWith("ab");
});

test("existingIds filter: excluded id absent from rendered results, included id present", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([
    inA,
    { user_id: "inB", handle: "excluded-bravo-9022", public_key: "pkB" },
  ]);
  render(<InvitePanel {...baseProps} existingIds={new Set(["inB"])} />);

  await typeAndDebounce("in");

  expect(screen.getByText("included-alpha-3140")).toBeTruthy();
  expect(screen.queryByText("excluded-bravo-9022")).toBeNull();
});

test("add success (not at limit): the chosen roles travel with the invite, not a doomed post-hoc assignment", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  h.inviteUserWithRoles.mockResolvedValue({ status: "pending" });
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  h.reload.mockClear();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  await waitFor(() => expect(baseProps.onMemberAdded).toHaveBeenCalled());
  expect(h.inviteUserWithRoles).toHaveBeenCalledWith({
    teamId: "t1", userId: "inA", handle: "included-alpha-3140", roleIds: ["r-mem"], roles: teamRoles,
  });
  expect(h.assign).not.toHaveBeenCalled();
  expect(h.reload).toHaveBeenCalled();
});

test("every ticked role is handed to the shared invite, in selection order", async () => {
  vi.useFakeTimers();
  const roles: TeamRole[] = [
    ...teamRoles,
    { id: "r-editor", team_id: "t1", name: "editor", is_builtin: true, permissions: 0, position: 2, created_at: "" },
  ];
  h.searchUsers.mockResolvedValue([inA]);
  h.inviteUserWithRoles.mockResolvedValue({ status: "already_member" });
  h.assign.mockResolvedValue(undefined);
  render(<InvitePanel {...baseProps} teamRoles={roles} />);

  fireEvent.click(screen.getByText("members.roleName.editor"));
  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  await waitFor(() => expect(baseProps.onMemberAdded).toHaveBeenCalled());
  expect(h.inviteUserWithRoles).toHaveBeenCalledWith(expect.objectContaining({ roleIds: ["r-mem", "r-editor"], roles }));
  // Applying them is the shared helper's job, not the panel's.
  expect(h.assign).not.toHaveBeenCalled();
});

test("add at seat limit: no invite call, BuySeatsModal shown with that user", async () => {
  h.usedSeats = 3;
  h.effectiveSeats = 3;
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  expect(h.inviteUserWithRoles).not.toHaveBeenCalled();
  const modal = await screen.findByTestId("buy-seats-modal");
  expect(modal.dataset.pendingUser).toBe("inA");
});

test("seats paid in the browser since the panel opened: the invite goes out, nothing is offered for sale", async () => {
  h.usedSeats = 3;
  h.effectiveSeats = 3;
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} />);
  await typeAndDebounce("in");
  vi.useRealTimers();
  h.reload.mockImplementationOnce(async () => { h.effectiveSeats = 4; });

  fireEvent.click(screen.getByText("included-alpha-3140"));

  await waitFor(() => expect(h.inviteUserWithRoles).toHaveBeenCalled());
  expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
});

test("the team's own seat count is refreshed too before seats are offered", async () => {
  const team = h.teams[0] as { ownerSeats?: { used: number; total: number } };
  team.ownerSeats = { used: 3, total: 3 };
  h.loadTeams.mockImplementationOnce(async () => { team.ownerSeats = { used: 3, total: 4 }; });
  try {
    vi.useFakeTimers();
    h.searchUsers.mockResolvedValue([inA]);
    render(<InvitePanel {...baseProps} />);
    await typeAndDebounce("in");
    vi.useRealTimers();

    fireEvent.click(screen.getByText("included-alpha-3140"));

    await waitFor(() => expect(h.inviteUserWithRoles).toHaveBeenCalled());
    expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
  } finally {
    delete team.ownerSeats;
  }
});

test("add at seat limit on a server without billing: an admin hint, never BuySeatsModal", async () => {
  h.billingEnabled = false;
  h.usedSeats = 3;
  h.effectiveSeats = 3;
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  expect(await screen.findByText("members.error.seatLimitReached")).toBeTruthy();
  expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
  expect(h.inviteUserWithRoles).not.toHaveBeenCalled();
});

test("email invite rejected 402 on a server without billing: an admin hint, never BuySeatsModal", async () => {
  h.billingEnabled = false;
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  h.inviteByEmailAddress.mockRejectedValue(Object.assign(new Error("x"), { code: 402 }));
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("a@b.com");
  vi.useRealTimers();
  fireEvent.click(await screen.findByRole("button", { name: /sendInviteLabel/ }));

  expect(await screen.findByText("members.error.seatLimitReached")).toBeTruthy();
  expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
});

test("a server without billing shows no buy-seats button and reads the uncapped owner as unlimited", () => {
  h.billingEnabled = false;
  h.effectiveSeats = null;
  render(<InvitePanel {...baseProps} />);
  expect(screen.queryByText("members.invite.buySeats")).toBeNull();
  expect(screen.getByText("members.invite.seatsUnlimited")).toBeTruthy();
});

test("add rejects {code:402} (not at limit): BuySeatsModal shown, no error text", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  h.inviteUserWithRoles.mockRejectedValue(Object.assign(new Error("x"), { code: 402 }));
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  const modal = await screen.findByTestId("buy-seats-modal");
  expect(modal.dataset.pendingUser).toBe("inA");
  expect(screen.queryByText("x")).toBeNull();
});

test("add rejects Error with '402' in message (no code prop): BuySeatsModal shown", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  h.inviteUserWithRoles.mockRejectedValue(new Error("boom 402 detail"));
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  const modal = await screen.findByTestId("buy-seats-modal");
  expect(modal.dataset.pendingUser).toBe("inA");
  expect(screen.queryByText("boom 402 detail")).toBeNull();
});

test("add rejects generic error (no 402): named inviteFailed message shown, BuySeatsModal NOT rendered", async () => {
  h.t.mockImplementation(interpolatingT);
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  h.inviteUserWithRoles.mockRejectedValue(new Error("nope"));
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  expect(await screen.findByText(/Could not invite included-alpha-3140 — nope/)).toBeTruthy();
  expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
});

test("add rejects a transport failure (no HTTP status): named message shown, no URL ever reaches the DOM", async () => {
  h.t.mockImplementation(interpolatingT);
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  h.inviteUserWithRoles.mockRejectedValue(
    new Error("error sending request for url (http://v68-server:8080/v1/teams/a5c2d19d/invite)"),
  );
  const { container } = render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  expect(await screen.findByText(/Could not invite included-alpha-3140/)).toBeTruthy();
  expect(container.textContent).not.toMatch(/http/i);
  // The dropdown also closes so the error is not hidden underneath it.
  await waitFor(() => expect(screen.queryByText("included-alpha-3140")).toBeNull());
});

test("email invite success (not at limit): inviteByEmailAddress(default role) + reload + onMemberAdded", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  h.inviteByEmailAddress.mockResolvedValue({ status: "invited" });
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("a@b.com");
  vi.useRealTimers();
  h.reload.mockClear();
  fireEvent.click(await screen.findByRole("button", { name: /sendInviteLabel/ }));

  await waitFor(() => expect(baseProps.onMemberAdded).toHaveBeenCalled());
  expect(h.inviteByEmailAddress).toHaveBeenCalledWith({ teamId: "t1", email: "a@b.com", roleName: "member", roleIds: ["r-mem"] });
  expect(h.reload).toHaveBeenCalled();
});

test("email invite the server could not email: the panel warns instead of reporting it sent", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  h.inviteByEmailAddress.mockResolvedValue({ status: "invited", email_sent: false });
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("a@b.com");
  vi.useRealTimers();
  fireEvent.click(await screen.findByRole("button", { name: /sendInviteLabel/ }));

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(interpolatingT("members.toast.invitationEmailNotSent", { email: "a@b.com" }));
  expect(screen.queryByText("members.toast.invitationSentToEmail")).toBeNull();
  expect(baseProps.onMemberAdded).toHaveBeenCalled();
});

test("email invite at seat limit: BuySeatsModal(null); inviteByEmailAddress NOT called", async () => {
  h.usedSeats = 3;
  h.effectiveSeats = 3;
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("a@b.com");
  vi.useRealTimers();
  fireEvent.click(await screen.findByRole("button", { name: /sendInviteLabel/ }));

  const modal = await screen.findByTestId("buy-seats-modal");
  expect(modal.dataset.pendingUser).toBe("none");
  expect(h.inviteByEmailAddress).not.toHaveBeenCalled();
});

test("email invite rejects 402: BuySeatsModal(null)", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  h.inviteByEmailAddress.mockRejectedValue(Object.assign(new Error("x"), { code: 402 }));
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("a@b.com");
  vi.useRealTimers();
  fireEvent.click(await screen.findByRole("button", { name: /sendInviteLabel/ }));

  const modal = await screen.findByTestId("buy-seats-modal");
  expect(modal.dataset.pendingUser).toBe("none");
});

test("email invite rejects generic error (no 402): named inviteFailed message shown, no modal", async () => {
  h.t.mockImplementation(interpolatingT);
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  h.inviteByEmailAddress.mockRejectedValue(new Error("nope"));
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("a@b.com");
  vi.useRealTimers();
  fireEvent.click(await screen.findByRole("button", { name: /sendInviteLabel|Send invite to/ }));

  expect(await screen.findByText(/Could not invite a@b.com — nope/)).toBeTruthy();
  expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
});

test("BuySeatsModal onSuccess: reloadSubscription + onMemberAdded called, modal closes", async () => {
  h.usedSeats = 3;
  h.effectiveSeats = 3;
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));
  await screen.findByTestId("buy-seats-modal");
  h.reload.mockClear();

  fireEvent.click(screen.getByTestId("buy-seats-success"));

  await waitFor(() => expect(baseProps.onMemberAdded).toHaveBeenCalled());
  expect(h.reload).toHaveBeenCalled();
  expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
});

test("no role selected: the Add action is disabled, a hint is shown, clicking does nothing", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} />);

  // "member" is auto-selected on mount; untick it so nothing is selected.
  fireEvent.click(screen.getByText("members.roleName.member"));
  expect(screen.getByText("members.invite.selectRoleHint")).toBeTruthy();

  await typeAndDebounce("in");
  vi.useRealTimers();

  const addButton = screen.getByText("included-alpha-3140").closest("button") as HTMLButtonElement;
  expect(addButton.disabled).toBe(true);
  fireEvent.click(addButton);
  expect(h.inviteUserWithRoles).not.toHaveBeenCalled();
});

test("no role selected: the email-invite action is disabled, clicking does nothing", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  render(<InvitePanel {...baseProps} />);

  fireEvent.click(screen.getByText("members.roleName.member"));
  await typeAndDebounce("a@b.com");
  vi.useRealTimers();

  const emailButton = (await screen.findByRole("button", { name: /sendInviteLabel/ })) as HTMLButtonElement;
  expect(emailButton.disabled).toBe(true);
  fireEvent.click(emailButton);
  expect(h.inviteByEmailAddress).not.toHaveBeenCalled();
});

const withCustomRole: TeamRole[] = [
  ...teamRoles,
  { id: "r-dba", team_id: "t1", name: "dba", is_builtin: false, permissions: 0, position: 2, created_at: "" },
];

test("an email invite sends every ticked role, named by a builtin one (#779)", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([]);
  h.inviteByEmailAddress.mockResolvedValue({ status: "invited" });
  render(<InvitePanel {...baseProps} teamRoles={withCustomRole} />);

  fireEvent.click(screen.getByText("dba"));
  await typeAndDebounce("a@b.com");
  vi.useRealTimers();
  fireEvent.click(await screen.findByRole("button", { name: /sendInviteLabel/ }));

  await waitFor(() => expect(h.inviteByEmailAddress).toHaveBeenCalled());
  expect(h.inviteByEmailAddress).toHaveBeenCalledWith(expect.objectContaining({ roleName: "member", roleIds: ["r-mem", "r-dba"] }));
});

test("buying seats mid-invite keeps every ticked role", async () => {
  vi.useFakeTimers();
  h.usedSeats = 3;
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} teamRoles={withCustomRole} />);

  fireEvent.click(screen.getByText("dba"));
  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  expect((await screen.findByTestId("buy-seats-modal")).getAttribute("data-role-ids")).toBe("r-mem,r-dba");
});

test("a team below Business is not offered custom roles to invite with", async () => {
  const team = useTeamStore.getState().teams[0] as { owner_tier?: string };
  team.owner_tier = "teams";
  try {
    render(<InvitePanel {...baseProps} teamRoles={withCustomRole} />);
    expect(screen.queryByText("dba")).toBeNull();
    expect(screen.getByText("members.roleName.member")).toBeTruthy();
  } finally {
    delete team.owner_tier;
  }
});

test("the Owner chip is not offered by a server without multiple owners", () => {
  h.multiOwner = false;
  render(<InvitePanel {...baseProps} />);
  expect(screen.queryByText("members.roleName.owner")).toBeNull();
});

test("a non-Owner sees the Owner chip greyed out with the reason", () => {
  h.myRoleIds = ["r-mem"];
  render(<InvitePanel {...baseProps} />);
  const chip = screen.getByText("members.roleName.owner").closest("button")!;
  expect(chip.disabled).toBe(true);
  expect(chip.title).toBe("members.invite.ownerOnlyOwners");
});

test("Owner replaces the other roles and is only sent after the confirmation", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  h.inviteUserWithRoles.mockResolvedValue({ status: "pending" });
  render(<InvitePanel {...baseProps} />);

  fireEvent.click(screen.getByText("members.roleName.owner"));
  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  expect(screen.getByText("members.ownership.invite.title")).toBeTruthy();
  expect(h.inviteUserWithRoles).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("members.ownership.invite.confirm"));

  await waitFor(() => expect(h.inviteUserWithRoles).toHaveBeenCalledWith(expect.objectContaining({ roleIds: ["r-owner"] })));
});

test("cancelling the Owner confirmation sends nothing", async () => {
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} />);

  fireEvent.click(screen.getByText("members.roleName.owner"));
  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));
  fireEvent.click(screen.getByText("common.action.cancel"));

  expect(screen.queryByText("members.ownership.invite.title")).toBeNull();
  expect(h.inviteUserWithRoles).not.toHaveBeenCalled();
});

test("picking another role after Owner drops Owner", () => {
  const roles: TeamRole[] = [
    ...teamRoles,
    { id: "r-editor", team_id: "t1", name: "editor", is_builtin: true, permissions: 0, position: 2, created_at: "" },
  ];
  render(<InvitePanel {...baseProps} teamRoles={roles} />);
  fireEvent.click(screen.getByText("members.roleName.owner"));
  fireEvent.click(screen.getByText("members.roleName.editor"));
  expect(screen.getByText("members.roleName.owner").closest("button")!.getAttribute("aria-pressed")).toBe("false");
});

test("a member inviting into someone else's unlimited team sees ∞, not their own plan, and no buy-seats", () => {
  h.t.mockImplementation(interpolatingT);
  h.teams = [{ id: "t1", owner_id: "boss", ownerSeats: { used: 3, total: null } }];
  render(<InvitePanel {...baseProps} />);
  expect(screen.getByText("3 / ∞ seats used")).toBeTruthy();
  expect(screen.queryByText(/available/)).toBeNull();
  expect(screen.queryByText(membersEn.members.invite.buySeats)).toBeNull();
});

test("a member inviting into someone else's capped team sees the owner's 2 / 5", () => {
  h.t.mockImplementation(interpolatingT);
  h.teams = [{ id: "t1", owner_id: "boss", ownerSeats: { used: 2, total: 5 } }];
  render(<InvitePanel {...baseProps} />);
  expect(screen.getByText("2 used · 3 available · 5 total")).toBeTruthy();
  expect(screen.queryByText(membersEn.members.invite.buySeats)).toBeNull();
});

test("the team's own seats drive the limit pre-check, not the viewer's full plan", async () => {
  h.usedSeats = 3;
  h.effectiveSeats = 3;
  h.teams = [{ id: "t1", owner_id: "boss", ownerSeats: { used: 1, total: null } }];
  h.inviteUserWithRoles.mockResolvedValue({ status: "pending" });
  vi.useFakeTimers();
  h.searchUsers.mockResolvedValue([inA]);
  render(<InvitePanel {...baseProps} />);

  await typeAndDebounce("in");
  vi.useRealTimers();
  fireEvent.click(screen.getByText("included-alpha-3140"));

  await waitFor(() => expect(h.inviteUserWithRoles).toHaveBeenCalled());
  expect(screen.queryByTestId("buy-seats-modal")).toBeNull();
});
