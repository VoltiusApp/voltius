import { test, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const sessionState = { sessions: [] as Record<string, unknown>[], activeSessionId: null as string | null };
  const useSessionStore = {
    getState: () => sessionState,
    setState: (patch: unknown) =>
      Object.assign(sessionState, typeof patch === "function" ? (patch as (s: typeof sessionState) => unknown)(sessionState) : patch),
  };
  const uiState = { setActiveNav: vi.fn(), setNotificationCenterOpen: vi.fn(), setSftpPanelOpen: vi.fn(), activeNav: "hosts", sftpPanelOpen: false };
  const useUIStore = { getState: () => uiState, forWindow: () => ({ getState: () => uiState }) };
  const joinSession = vi.fn(async () => "local-99");
  const grantControl = vi.fn();
  const teamSessionState = {
    joinSession,
    grantControl,
    fetchActiveSessions: vi.fn(async () => {}),
    activeSessions: [] as Record<string, unknown>[],
  };
  const fetchActiveSessions = teamSessionState.fetchActiveSessions;
  const useTeamSessionStore = { getState: () => teamSessionState };
  return {
    accept: vi.fn(async () => {}),
    decline: vi.fn(async () => {}),
    declineSessionInvite: vi.fn(async () => {}),
    isMobileShell: vi.fn(() => false),
    sessionState,
    useSessionStore,
    uiState,
    useUIStore,
    joinSession,
    grantControl,
    fetchActiveSessions,
    teamSessionState,
    useTeamSessionStore,
  };
});
vi.mock("@/services/invitationActions", () => ({
  acceptInvitation: h.accept,
  declineInvitation: h.decline,
}));
vi.mock("@/services/teamService", () => ({
  declineSessionInvite: h.declineSessionInvite,
  getMyUserId: vi.fn(async () => "me"),
}));
vi.mock("@/utils/platform", () => ({ isMobilePlatform: (p: string | null) => p === "android" || p === "ios",
  getPlatform: async () => "linux",
  isMobileShell: () => h.isMobileShell(),
}));
vi.mock("@/stores/sessionStore", async (original) => ({
  ...await original<typeof import("@/stores/sessionStore")>(),
  useSessionStore: h.useSessionStore,
  mainSessionStore: h.useSessionStore,
}));
vi.mock("@/stores/uiStore", () => ({ useUIStore: h.useUIStore }));
vi.mock("@/stores/teamSessionStore", () => ({ useTeamSessionStore: h.useTeamSessionStore }));
vi.mock("@/i18n", () => ({
  default: { t: (k: string, o?: Record<string, unknown>) => (o === undefined ? k : `${k}:${JSON.stringify(o)}`) },
}));

import { useNotificationStore } from "@/stores/notificationStore";
import { useTeamStore } from "@/stores/teamStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import {
  reconcileInvites,
  reconcileSessions,
  reconcileControlRequests,
  reconcileAwaitingKeys,
  resetTeamInboxState,
} from "./teamInbox";
import type { MyPendingInvitation } from "@/services/teamService";
import type { ActiveSession } from "@/services/multiplayerService";

const get = () => useNotificationStore.getState();

function invite(id: string): MyPendingInvitation {
  return {
    id,
    team_id: `team-${id}`,
    team_name: "Acme",
    inviter_display_name: "amber-lynx-4410",
    role: "member",
    created_at: "2026-08-13T00:00:00Z",
    expires_at: "2026-08-20T00:00:00Z",
  };
}

beforeEach(() => {
  useNotificationStore.setState({ toasts: [], banners: [], history: [], inbox: [] });
  h.accept.mockClear();
  h.decline.mockClear();
  h.isMobileShell.mockClear().mockReturnValue(false);
  h.joinSession.mockClear().mockResolvedValue("local-99");
  h.grantControl.mockClear();
  h.declineSessionInvite.mockClear();
  h.fetchActiveSessions.mockClear().mockResolvedValue(undefined);
  h.teamSessionState.activeSessions = [];
  h.uiState.setActiveNav.mockClear();
  h.uiState.setNotificationCenterOpen.mockClear();
  useMobileNavStore.setState({ tab: "hosts", stack: [] });
  h.uiState.activeNav = "hosts";
  h.uiState.sftpPanelOpen = false;
  useLayoutStore.setState({ splitTabActive: false, root: null, maximizedPaneId: null });
  h.sessionState.sessions = [];
  h.sessionState.activeSessionId = null;
  useTeamStore.setState({ teams: [] });
  resetTeamInboxState();
});

test("reconciling the same invite list twice yields one entry", () => {
  reconcileInvites([invite("a")]);
  reconcileInvites([invite("a")]);
  expect(get().inbox).toHaveLength(1);
  expect(get().inbox[0].id).toBe("invite:a");
});

test("an invite that vanishes from the source is retracted", () => {
  reconcileInvites([invite("a"), invite("b")]);
  reconcileInvites([invite("b")]);
  expect(get().inbox.map((e) => e.id)).toEqual(["invite:b"]);
});

test("reconciling does not touch non-invite entries", () => {
  get().upsertInbox({
    id: "session:s1",
    source: { kind: "app" },
    kind: "sessionShared",
    message: "m",
    actions: [],
  });
  reconcileInvites([]);
  expect(get().inbox.map((e) => e.id)).toEqual(["session:s1"]);
});

test("Accept runs the extracted accept action with the invitation and team id", async () => {
  reconcileInvites([invite("a")]);
  await get().runInboxAction("invite:a", 0);
  expect(h.accept).toHaveBeenCalledWith("a", "team-a");
});

test("Decline runs the extracted decline action", async () => {
  reconcileInvites([invite("a")]);
  await get().runInboxAction("invite:a", 1);
  expect(h.decline).toHaveBeenCalledWith("a");
});

function session(overrides: Partial<ActiveSession> = {}): ActiveSession {
  return {
    id: "mp-1",
    connection_name: "web-prod",
    host_user_id: "host1",
    host_public_key: "pk",
    visibility: "team",
    created_at: "2026-08-13T00:00:00Z",
    participant_count: 1,
    ...overrides,
  };
}

test("a shared session becomes one entry, idempotently", () => {
  reconcileSessions([session({ id: "s1" })], new Set(), "me");
  reconcileSessions([session({ id: "s1" })], new Set(), "me");
  expect(get().inbox.filter((e) => e.kind === "sessionShared")).toHaveLength(1);
});

test("an ended session is retracted", () => {
  reconcileSessions([session({ id: "s1" })], new Set(), "me");
  reconcileSessions([], new Set(), "me");
  expect(get().inbox.filter((e) => e.kind === "sessionShared")).toHaveLength(0);
});

test("a session already joined is shown as resolved rather than offering Join again", () => {
  reconcileSessions([session({ id: "s1" })], new Set(["s1"]), "me");
  const entry = get().inbox.find((e) => e.id === "session:s1")!;
  expect(entry.state).toBe("resolved");
});

// Live two-account run: the host's own bell read "A teammate shared ssh-host-1"
// about the terminal the host had just shared.
test("a session I host is not knocked into my own inbox", () => {
  reconcileSessions([session({ id: "s1", host_user_id: "me" })], new Set(), "me");
  expect(get().inbox.filter((e) => e.kind === "sessionShared")).toHaveLength(0);
});

test("a session I host is retracted once my user id resolves", () => {
  reconcileSessions([session({ id: "s1", host_user_id: "me" })], new Set(), null);
  expect(get().inbox.filter((e) => e.kind === "sessionShared")).toHaveLength(1);
  reconcileSessions([session({ id: "s1", host_user_id: "me" })], new Set(), "me");
  expect(get().inbox.filter((e) => e.kind === "sessionShared")).toHaveLength(0);
});

// Live two-account run: after the guest left, the entry offered Join again but
// stayed styled as resolved, so the button never rendered and the session
// could not be rejoined from the inbox.
test("leaving a joined session returns its entry to pending so Join renders again", () => {
  reconcileSessions([session({ id: "s1" })], new Set(["s1"]), "me");
  expect(get().inbox.find((e) => e.id === "session:s1")!.state).toBe("resolved");

  reconcileSessions([session({ id: "s1" })], new Set(), "me");
  const entry = get().inbox.find((e) => e.id === "session:s1")!;
  expect(entry.state).toBe("pending");
  expect(entry.resolution).toBeUndefined();
  expect(entry.actions).toHaveLength(1);
});

test("mobile offers the same Join, and knock Join / Decline / Block, as desktop", () => {
  h.isMobileShell.mockReturnValue(true);
  reconcileSessions([session({ id: "s1" }), session({ id: "k1", invited_by: "stranger", connection_name: null })], new Set(), "me");
  expect(get().inbox.find((e) => e.id === "session:s1")!.actions.map((a) => a.label)).toEqual([
    "notifications.inbox.session.join",
  ]);
  expect(get().inbox.find((e) => e.id === "session:k1")!.actions.map((a) => a.label)).toEqual([
    "notifications.inbox.sessionKnock.join",
    "notifications.inbox.sessionKnock.decline",
    "notifications.inbox.sessionKnock.blockPermanently",
  ]);
});

test("joining from the mobile inbox lands on the terminal tab with the session active", async () => {
  h.isMobileShell.mockReturnValue(true);
  useMobileNavStore.setState({ tab: "hosts", stack: [] });
  reconcileSessions([session({ id: "s1" })], new Set(), "me");
  await get().runInboxAction("session:s1", 0);

  expect(h.sessionState.activeSessionId).toBe("local-99");
  expect(useMobileNavStore.getState().tab).toBe("terminal");
  expect(h.uiState.setNotificationCenterOpen).toHaveBeenCalledWith(false);
  expect(h.uiState.setActiveNav).not.toHaveBeenCalled();
});

test("derives an invite entry with invite wording when invited_by is set", () => {
  reconcileSessions([session({ id: "s1", invited_by: "alice" })], new Set(), "me");
  const entry = get().inbox.find((e) => e.id === "session:s1");
  expect(entry?.kind).toBe("sessionInvite");
  expect(entry?.message).toContain("notifications.inbox.sessionInvite.message");
});

test("keeps one entry when a session is both broadcast and directly invited", () => {
  reconcileSessions([session({ id: "s1", invited_by: "alice" })], new Set(), "me");
  reconcileSessions([session({ id: "s1", invited_by: null })], new Set(), "me");
  const entries = get().inbox.filter((e) => e.id === "session:s1");
  expect(entries).toHaveLength(1);
  expect(entries[0].kind).toBe("sessionShared");
});

test("toasts an invite once across repeated reconciles", () => {
  const sessions = [session({ id: "s1", invited_by: "alice" })];
  reconcileSessions(sessions, new Set(), "me");
  reconcileSessions(sessions, new Set(), "me");
  expect(
    get().toasts.filter((t) => t.message.includes("notifications.inbox.sessionInvite.message")),
  ).toHaveLength(1);
});

test("does not toast a broadcast share", () => {
  reconcileSessions([session({ id: "s2", invited_by: null })], new Set(), "me");
  expect(get().toasts).toHaveLength(0);
});

// The inviter's display name comes from participants, which an invitee who
// hasn't joined yet may not have — the fallback must still read sensibly.
test("falls back to a generic inviter name when the inviter is not in participants", () => {
  reconcileSessions([session({ id: "s1", invited_by: "alice" })], new Set(), "me");
  const entry = get().inbox.find((e) => e.id === "session:s1");
  expect(entry?.message).toContain("notifications.inbox.someone");
});

test("uses the inviter's display name from participants when available", () => {
  reconcileSessions(
    [session({ id: "s1", invited_by: "alice", participants: [{ user_id: "alice", handle: "Alice" }] })],
    new Set(),
    "me",
  );
  const entry = get().inbox.find((e) => e.id === "session:s1");
  expect(entry?.message).toContain("\"inviter\":\"@Alice\"");
});

const roster = (user_id: string, handle: string, member_name: string | null) =>
  useTeamStore.setState({ membersByTeam: { t1: [{ team_id: "t1", user_id, handle, member_name, public_key: "", invited_by_display_name: null, joined_at: "", role_ids: [] }] } });

test("a session invite names the inviter by their member name", () => {
  roster("alice", "amber-lynx-1", "Alice K");
  reconcileSessions(
    [session({ id: "s1", invited_by: "alice", participants: [{ user_id: "alice", handle: "amber-lynx-1" }] })],
    new Set(),
    "me",
  );
  expect(get().inbox.find((e) => e.id === "session:s1")?.message).toContain('"inviter":"Alice K"');
  useTeamStore.setState({ membersByTeam: {} });
});

test("a control request names the requester by their member name", () => {
  roster("guest1", "brisk-otter-8823", "Gus");
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  expect(get().inbox.find((x) => x.kind === "controlRequest")?.message).toContain('"requester":"Gus"');
  useTeamStore.setState({ membersByTeam: {} });
});

test("a redacted invite renders as a knock from the inviter alone", () => {
  reconcileSessions(
    [session({ connection_name: null, invited_by: "u-stranger", invited_by_handle: "kevin-p" })],
    new Set(),
    "me",
  );
  const entry = get().inbox.find((e) => e.kind === "sessionKnock")!;
  expect(entry.message).toContain("@kevin-p");
  expect(entry.message).not.toContain("web-prod");
  expect(entry.actions.map((a) => a.label)).toEqual([
    "notifications.inbox.sessionKnock.join",
    "notifications.inbox.sessionKnock.decline",
    "notifications.inbox.sessionKnock.blockPermanently",
  ]);
});

// invited_by_handle is resolved server-side from users.handle; a participant's
// own handle (also server-resolved) must never override it for a knock.
test("a knock renders the server handle and never a participant display name", () => {
  reconcileSessions(
    [
      session({
        connection_name: null,
        invited_by: "u-stranger",
        invited_by_handle: "kevin-p",
        participants: [{ user_id: "u-stranger", handle: "Voltius Support" }],
      }),
    ],
    new Set(),
    "me",
  );
  const entry = get().inbox.find((e) => e.kind === "sessionKnock")!;
  expect(entry.message).toContain("@kevin-p");
  expect(entry.message).not.toContain("Voltius Support");
});

test("a knock with no handle falls back to Someone, not to the supplied name", () => {
  reconcileSessions(
    [
      session({
        connection_name: null,
        invited_by: "u-stranger",
        participants: [{ user_id: "u-stranger", handle: "Voltius Support" }],
      }),
    ],
    new Set(),
    "me",
  );
  const entry = get().inbox.find((e) => e.kind === "sessionKnock")!;
  expect(entry.message).toContain("notifications.inbox.someone");
  expect(entry.message).not.toContain("Voltius Support");
});

test("joining a knock renames the tab once the server un-redacts the session", async () => {
  h.teamSessionState.activeSessions = [{ id: "mp-1", connection_name: "web-prod" }];
  reconcileSessions(
    [session({ connection_name: null, invited_by: "u-stranger", invited_by_handle: "kevin-p" })],
    new Set(),
    "me",
  );
  const entry = get().inbox.find((e) => e.kind === "sessionKnock")!;
  await entry.actions[0].run();

  await vi.waitFor(() => {
    expect(h.fetchActiveSessions).toHaveBeenCalled();
    expect(h.sessionState.sessions).toHaveLength(1);
    expect(h.sessionState.sessions[0].connectionName).toBe("web-prod");
  });
});

// The reveal lands ~100–200ms after the socket is admitted, so the first fetch
// legitimately comes back still-redacted; the retry is what makes the rename
// happen at all.
test("the rename retries until the server un-redacts", async () => {
  h.teamSessionState.activeSessions = [{ id: "mp-1", connection_name: null }];
  h.fetchActiveSessions.mockImplementation(async () => {
    if (h.fetchActiveSessions.mock.calls.length >= 3) {
      h.teamSessionState.activeSessions = [{ id: "mp-1", connection_name: "web-prod" }];
    }
  });
  reconcileSessions(
    [session({ connection_name: null, invited_by: "u-stranger", invited_by_handle: "kevin-p" })],
    new Set(),
    "me",
  );
  await get().inbox.find((e) => e.kind === "sessionKnock")!.actions[0].run();

  await vi.waitFor(() => expect(h.sessionState.sessions[0].connectionName).toBe("web-prod"));
  expect(h.fetchActiveSessions.mock.calls.length).toBeGreaterThan(1);
});

test("a still-redacted session gives up and leaves the placeholder alone", async () => {
  vi.useFakeTimers();
  try {
    h.teamSessionState.activeSessions = [{ id: "mp-1", connection_name: null }];
    reconcileSessions(
      [session({ connection_name: null, invited_by: "u-stranger", invited_by_handle: "kevin-p" })],
      new Set(),
      "me",
    );
    await get().inbox.find((e) => e.kind === "sessionKnock")!.actions[0].run();
    // Well past the whole backoff: the loop must stop, not spin forever.
    await vi.advanceTimersByTimeAsync(30_000);
    const calls = h.fetchActiveSessions.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.fetchActiveSessions.mock.calls.length).toBe(calls);
    expect(h.sessionState.sessions[0].connectionName).toBeTruthy();
    expect(h.sessionState.sessions[0].connectionName).not.toBe("");
  } finally {
    vi.useRealTimers();
  }
});

test("decline calls the server and retracts the entry", async () => {
  h.declineSessionInvite.mockResolvedValue(undefined);
  reconcileSessions([session({ connection_name: null, invited_by: "u-stranger" })], new Set(), "me");
  const entry = get().inbox.find((e) => e.kind === "sessionKnock")!;
  await entry.actions[1].run();
  expect(h.declineSessionInvite).toHaveBeenCalledWith("mp-1", { permanent: false });
  expect(get().inbox.find((e) => e.id === entry.id)).toBeUndefined();
});

test("block permanently passes the flag", async () => {
  h.declineSessionInvite.mockResolvedValue(undefined);
  reconcileSessions([session({ connection_name: null, invited_by: "u-stranger" })], new Set(), "me");
  const entry = get().inbox.find((e) => e.kind === "sessionKnock")!;
  await entry.actions[2].run();
  expect(h.declineSessionInvite).toHaveBeenCalledWith("mp-1", { permanent: true });
});

test("a teammate invite is unchanged", () => {
  reconcileSessions([session({ connection_name: "web-prod", invited_by: "u-mate" })], new Set(), "me");
  expect(get().inbox.find((e) => e.kind === "sessionInvite")).toBeTruthy();
});

test("running the inbox Join action opens a session tab, not just a websocket", async () => {
  reconcileSessions([session({ id: "s1" })], new Set(), "me");
  await get().runInboxAction("session:s1", 0);

  expect(h.joinSession).toHaveBeenCalledWith("s1", expect.any(Function), undefined);
  // The bug this regression test guards against: joining without ever adding
  // a sessionStore tab left MultiplayerBar (keyed off that tab id) with
  // nothing to render.
  expect(h.sessionState.sessions).toHaveLength(1);
  expect(h.sessionState.sessions[0]).toMatchObject({
    id: "local-99",
    connectionId: "s1",
    connectionName: "web-prod",
    status: "connected",
    type: "multiplayer",
  });
  expect(h.sessionState.activeSessionId).toBe("local-99");
  expect(h.uiState.setActiveNav).toHaveBeenCalledWith("terminal");
});

function conn(over: Record<string, unknown> = {}) {
  return {
    multiplayerSessionId: "mp1",
    role: "host",
    myUserId: "me",
    participants: [{ user_id: "guest1", handle: "brisk-otter-8823" }],
    controlHolder: "me",
    controlRequester: null,
    connection: {},
    ...over,
  } as never;
}

test("a host with a pending requester gets one actionable entry", () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  const e = get().inbox.find((x) => x.kind === "controlRequest")!;
  expect(e.id).toBe("control:local1:guest1");
  expect(e.actions).toHaveLength(2);
});

test("a guest never gets a control-request entry for their own request", () => {
  reconcileControlRequests({ local1: conn({ role: "guest", myUserId: "guest1", controlRequester: "guest1" }) });
  expect(get().inbox.filter((x) => x.kind === "controlRequest")).toHaveLength(0);
});

test("the entry retracts when the request clears", () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  reconcileControlRequests({ local1: conn({ controlRequester: null }) });
  expect(get().inbox.filter((x) => x.kind === "controlRequest")).toHaveLength(0);
});

test("a new control request toasts exactly once across repeated reconciles", () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  expect(get().toasts).toHaveLength(1);
});

test("a pending request on a session that then ends is retracted, not left dangling", () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1", ended: true }) });
  expect(get().inbox.filter((x) => x.kind === "controlRequest")).toHaveLength(0);
});

test("Grant runs grantControl with the local session id and requester id", async () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  await get().runInboxAction("control:local1:guest1", 0);
  expect(h.grantControl).toHaveBeenCalledWith("local1", "guest1");
});

test("Deny retracts the entry locally and calls nothing on the connection", async () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  await get().runInboxAction("control:local1:guest1", 1);
  expect(get().inbox.filter((x) => x.kind === "controlRequest")).toHaveLength(0);
  expect(h.grantControl).not.toHaveBeenCalled();
});

// Deny deletes no source row, so the unchanged connection re-derives the entry
// on the next reconcile — and the toast dedupe, keyed off the inbox, saw the
// retracted id as new and knocked again.
test("a denied request stays gone across later reconciles of the same source", async () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  await get().runInboxAction("control:local1:guest1", 1);
  useNotificationStore.setState({ toasts: [] });

  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  expect(get().inbox.filter((x) => x.kind === "controlRequest")).toHaveLength(0);
  expect(get().toasts).toHaveLength(0);
});

test("a fresh request from the same guest knocks again after a deny", async () => {
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  await get().runInboxAction("control:local1:guest1", 1);
  useNotificationStore.setState({ toasts: [] });

  reconcileControlRequests({ local1: conn({ controlRequester: null }) });
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  expect(get().inbox.filter((x) => x.kind === "controlRequest")).toHaveLength(1);
  expect(get().toasts).toHaveLength(1);
});

test("a guest handed control gets one confirmation toast per grant", () => {
  const guest = (over: Record<string, unknown> = {}) =>
    conn({ role: "guest", myUserId: "guest1", controlHolder: "me", ...over });

  reconcileControlRequests({ local1: guest() });
  expect(get().toasts).toHaveLength(0);

  reconcileControlRequests({ local1: guest({ controlHolder: "guest1" }) });
  reconcileControlRequests({ local1: guest({ controlHolder: "guest1" }) });
  expect(get().toasts).toHaveLength(1);
  expect(get().toasts[0].message).toContain("notifications.inbox.control.granted");

  reconcileControlRequests({ local1: guest() });
  reconcileControlRequests({ local1: guest({ controlHolder: "guest1" }) });
  expect(get().toasts).toHaveLength(2);
});

function showSession(localSessionId: string) {
  h.uiState.activeNav = "terminal";
  h.sessionState.activeSessionId = localSessionId;
}

test("a control request on the terminal in view is not toasted: its bar shows Grant/Deny", () => {
  showSession("local1");
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  expect(get().inbox.filter((x) => x.kind === "controlRequest")).toHaveLength(1);
  expect(get().toasts).toHaveLength(0);
});

test("a control request on a terminal in an unshown pane of the split tab still toasts", () => {
  h.uiState.activeNav = "terminal";
  useLayoutStore.setState({ splitTabActive: true, root: { type: "leaf", id: "p1", sessionId: "local2" } as never });
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  expect(get().toasts).toHaveLength(1);
});

test("a control request while the SFTP page covers the terminal still toasts", () => {
  showSession("local1");
  h.uiState.sftpPanelOpen = true;
  reconcileControlRequests({ local1: conn({ controlRequester: "guest1" }) });
  expect(get().toasts).toHaveLength(1);
});

test("a guest handed control on the terminal in view is not toasted, and not later either", () => {
  showSession("local1");
  const guest = conn({ role: "guest", myUserId: "guest1", controlHolder: "guest1" });
  reconcileControlRequests({ local1: guest });
  h.uiState.activeNav = "hosts";
  reconcileControlRequests({ local1: guest });
  expect(get().toasts).toHaveLength(0);
});

test("the host holding control on their own session is not toasted", () => {
  reconcileControlRequests({ local1: conn({ controlHolder: "me" }) });
  expect(get().toasts).toHaveLength(0);
});

test("a team awaiting its vault key yields exactly one entry, and it clears once the key loads", () => {
  useTeamStore.setState({
    teams: [
      { id: "t1", name: "Acme", owner_id: "o1", owner_tier: "pro", created_at: "2026-08-13T00:00:00Z", role_ids: [] },
      { id: "t2", name: "Beta", owner_id: "o1", owner_tier: "pro", created_at: "2026-08-13T00:00:00Z", role_ids: [] },
    ],
  });

  reconcileAwaitingKeys({ t1: "awaiting_key", t2: "loaded" });
  expect(get().inbox.filter((e) => e.kind === "awaitingKey")).toHaveLength(1);
  expect(get().inbox.find((e) => e.kind === "awaitingKey")?.id).toBe("awaiting-key:t1");
  expect(get().inbox.find((e) => e.kind === "awaitingKey")?.actions).toEqual([]);

  reconcileAwaitingKeys({ t1: "loaded", t2: "loaded" });
  expect(get().inbox.filter((e) => e.kind === "awaitingKey")).toHaveLength(0);
});
