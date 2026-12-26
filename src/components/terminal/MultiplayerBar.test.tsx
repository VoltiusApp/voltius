import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  grant: vi.fn(),
  revoke: vi.fn(),
  release: vi.fn(),
  remove: vi.fn(),
  stop: vi.fn(),
  leave: vi.fn(),
  closeTabs: vi.fn(),
  toast: vi.fn(),
  blocked: undefined as string | undefined,
}));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const state: { connections: Record<string, unknown> } = { connections: {} };
vi.mock("@/stores/teamSessionStore", () => ({
  useTeamSessionStore: (
    sel: (s: {
      connections: Record<string, unknown>;
      requestControl: typeof h.request;
      grantControl: typeof h.grant;
      revokeControl: typeof h.revoke;
      releaseControl: typeof h.release;
      removeParticipant: typeof h.remove;
      stopSharing: typeof h.stop;
      leaveSession: typeof h.leave;
    }) => unknown,
  ) =>
    sel({
      connections: state.connections,
      requestControl: h.request,
      grantControl: h.grant,
      revokeControl: h.revoke,
      releaseControl: h.release,
      removeParticipant: h.remove,
      stopSharing: h.stop,
      leaveSession: h.leave,
    }),
}));
vi.mock("@/services/closeSession", () => ({ closeSessionTabs: h.closeTabs }));
vi.mock("@/hooks/useSessionLocked", () => ({ useDismissBlockedReason: () => h.blocked }));

import { MultiplayerBar } from "./MultiplayerBar";
import { useTeamStore } from "@/stores/teamStore";

const LOCAL_ID = "local1";

interface MpState {
  role: "host" | "guest";
  myUserId: string;
  controlHolder: string;
  controlRequester: string | null;
  ended: boolean;
  participants: Array<{ user_id: string; handle: string }>;
}

function mk(overrides: Partial<MpState> = {}): MpState {
  return {
    role: "host",
    myUserId: "me",
    controlHolder: "",
    controlRequester: null,
    ended: false,
    participants: [],
    ...overrides,
  };
}

beforeEach(() => {
  state.connections = {};
  h.request.mockReset();
  h.grant.mockReset();
  h.revoke.mockReset();
  h.release.mockReset();
  h.remove.mockReset();
  h.stop.mockReset().mockResolvedValue(undefined);
  h.leave.mockReset();
  h.closeTabs.mockReset();
  h.toast.mockReset();
});
afterEach(() => {
  cleanup();
  useTeamStore.setState({ membersByTeam: {} });
});

test("no connection entry -> renders nothing", () => {
  state.connections = {};
  const { container } = render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(container.firstChild).toBeNull();
});

test("live indicator: ended shows ended text regardless of role", () => {
  state.connections[LOCAL_ID] = mk({ ended: true, role: "host" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.getByText("terminal.multiplayerBar.ended")).toBeTruthy();
  expect(screen.queryByText("terminal.multiplayerBar.sharing")).toBeNull();
});

test("live indicator: host not ended shows sharing", () => {
  state.connections[LOCAL_ID] = mk({ ended: false, role: "host" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.getByText("terminal.multiplayerBar.sharing")).toBeTruthy();
});

test("live indicator: participant not ended shows watching", () => {
  state.connections[LOCAL_ID] = mk({ ended: false, role: "guest" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.getByText("terminal.multiplayerBar.watching")).toBeTruthy();
});

test("participant, not control holder, not ended -> request-control button present; click requests control", () => {
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "me", controlHolder: "other" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  const btn = screen.getByText("terminal.multiplayerBar.requestControl");
  fireEvent.click(btn);
  expect(h.request).toHaveBeenCalledWith(LOCAL_ID);
});

test("host in the same state -> request-control button absent (gate on !isHost)", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlHolder: "other" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.queryByText("terminal.multiplayerBar.requestControl")).toBeNull();
});

test("participant holds control -> status reads youHaveControl, not watching; request button absent", () => {
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "me", controlHolder: "me" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.getByText("terminal.multiplayerBar.youHaveControl")).toBeTruthy();
  expect(screen.queryByText("terminal.multiplayerBar.watching")).toBeNull();
  expect(screen.queryByText("terminal.multiplayerBar.requestControl")).toBeNull();
});

test("host + pending request -> grant click calls grantControl(id, requester); deny click calls revokeControl(id)", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlRequester: "other" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  fireEvent.click(screen.getByText("terminal.multiplayerBar.grant"));
  expect(h.grant).toHaveBeenCalledWith(LOCAL_ID, "other");
  fireEvent.click(screen.getByText("terminal.multiplayerBar.deny"));
  expect(h.revoke).toHaveBeenCalledWith(LOCAL_ID);
});

test("host with controlRequester === myUserId -> pending block absent (hasPendingRequest false)", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlRequester: "me" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.queryByText("terminal.multiplayerBar.grant")).toBeNull();
  expect(screen.queryByText("terminal.multiplayerBar.deny")).toBeNull();
});

test("host, not control holder, someone else holds control -> revoke button present; click calls revokeControl(id)", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlHolder: "other" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  const btn = screen.getByText("terminal.multiplayerBar.revoke");
  fireEvent.click(btn);
  expect(h.revoke).toHaveBeenCalledWith(LOCAL_ID);
});

test("stop/leave routing: host click calls stopSharing(id) only", async () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  fireEvent.click(screen.getByText("terminal.multiplayerBar.stop"));
  await Promise.resolve();
  expect(h.stop).toHaveBeenCalledWith(LOCAL_ID);
  expect(h.leave).not.toHaveBeenCalled();
  expect(h.closeTabs).not.toHaveBeenCalled();
});

test("stop/leave routing: participant click closes the tab through the guarded close", async () => {
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "me" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  fireEvent.click(screen.getByText("terminal.multiplayerBar.leave"));
  await Promise.resolve();
  expect(h.closeTabs).toHaveBeenCalledWith([LOCAL_ID]);
  expect(h.stop).not.toHaveBeenCalled();
});

test("a guest on a locked tab sees Leave greyed out with the reason", () => {
  h.blocked = "Unlock the tab to close it";
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "me" });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  const leave = screen.getByText("terminal.multiplayerBar.leave").closest("button")!;
  expect(leave.disabled).toBe(true);
  expect(leave.title).toBe("Unlock the tab to close it");
  h.blocked = undefined;
});

test("on touch a locked guest's Leave stays tappable and explains instead of leaving", () => {
  h.blocked = "Unlock the tab to close it";
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "me" });
  const { container } = render(<MultiplayerBar localSessionId={LOCAL_ID} touch />);
  const leave = container.querySelector<HTMLButtonElement>("[data-multiplayer-leave]")!;
  expect(leave.disabled).toBe(false);
  expect(leave.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(leave);
  expect(h.toast).toHaveBeenCalledWith("info", "Unlock the tab to close it", { archive: false });
  expect(h.closeTabs).not.toHaveBeenCalled();
  h.blocked = undefined;
});

test("on touch an unlocked guest leaves with one tap", () => {
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "me" });
  const { container } = render(<MultiplayerBar localSessionId={LOCAL_ID} touch />);
  fireEvent.click(container.querySelector("[data-multiplayer-leave]")!);
  expect(h.closeTabs).toHaveBeenCalledWith([LOCAL_ID]);
});

test("ended hides control actions: host+pending+ended -> grant/deny/revoke absent; stop/leave still present", () => {
  state.connections[LOCAL_ID] = mk({
    role: "host",
    myUserId: "me",
    controlRequester: "other",
    controlHolder: "other",
    ended: true,
  });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.queryByText("terminal.multiplayerBar.grant")).toBeNull();
  expect(screen.queryByText("terminal.multiplayerBar.deny")).toBeNull();
  expect(screen.queryByText("terminal.multiplayerBar.revoke")).toBeNull();
  expect(screen.getByText("terminal.multiplayerBar.stop")).toBeTruthy();
});

test("ended hides control actions: participant+ended -> request button absent; leave still present", () => {
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "me", ended: true });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.queryByText("terminal.multiplayerBar.requestControl")).toBeNull();
  expect(screen.getByText("terminal.multiplayerBar.leave")).toBeTruthy();
});

test("a guest who has requested control sees the waiting state, not the request button", () => {
  state.connections = { [LOCAL_ID]: mk({ role: "guest", myUserId: "g1", controlHolder: "h1", controlRequester: "g1" }) };
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.getByText("terminal.multiplayerBar.requestPending")).toBeTruthy();
  expect(screen.queryByText("terminal.multiplayerBar.requestControl")).toBeNull();
});

test("a guest with no pending request still sees the request button", () => {
  state.connections = { [LOCAL_ID]: mk({ role: "guest", myUserId: "g1", controlHolder: "h1", controlRequester: null }) };
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.getByText("terminal.multiplayerBar.requestControl")).toBeTruthy();
});

test("control holder's avatar tooltip carries the member name and the has-control text", () => {
  useTeamStore.setState({
    membersByTeam: { t1: [{ team_id: "t1", user_id: "u2", handle: "swift-otter-1", member_name: "Jan Novák", role_ids: [] } as never] },
  });
  state.connections[LOCAL_ID] = mk({ controlHolder: "u2", participants: [{ user_id: "u2", handle: "swift-otter-1" }] });
  const { container } = render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  const tip = container.querySelector('[title*="Jan Novák"]')?.getAttribute("title");
  expect(tip).toBe("Jan Novák · shared.presence.hasControl");
});

const twoPeople = [{ user_id: "me", handle: "host-handle" }, { user_id: "g1", handle: "guest-handle" }];

test("the host clicks a participant's avatar and hands them control without a request", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlHolder: "me", participants: twoPeople });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  fireEvent.click(screen.getByRole("button", { name: "@guest-handle" }));
  fireEvent.click(screen.getByText("terminal.multiplayerBar.giveControl"));
  expect(h.grant).toHaveBeenCalledWith(LOCAL_ID, "g1");
});

test("right-clicking the holder's avatar takes control back; the same menu removes them", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlHolder: "g1", participants: twoPeople });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  fireEvent.contextMenu(screen.getByRole("button", { name: "@guest-handle" }));
  fireEvent.click(screen.getByText("terminal.multiplayerBar.takeBackControl"));
  expect(h.revoke).toHaveBeenCalledWith(LOCAL_ID);
  fireEvent.contextMenu(screen.getByRole("button", { name: "@guest-handle" }));
  fireEvent.click(screen.getByText("terminal.multiplayerBar.removeFromSession"));
  expect(h.remove).toHaveBeenCalledWith(LOCAL_ID, "g1");
});

test("a guest holding control hands it back from their own avatar", () => {
  state.connections[LOCAL_ID] = mk({ role: "guest", myUserId: "g1", controlHolder: "g1", participants: twoPeople });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  fireEvent.click(screen.getByRole("button", { name: "@guest-handle" }));
  fireEvent.click(screen.getByText("terminal.multiplayerBar.handBackControl"));
  expect(h.release).toHaveBeenCalledWith(LOCAL_ID);
});

test("a removed guest is told the host removed them", () => {
  state.connections[LOCAL_ID] = { ...mk({ role: "guest", ended: true }), removedByHost: true };
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  expect(screen.getByText("terminal.multiplayerBar.removed")).toBeTruthy();
});

test("on touch the avatar row opens the people sheet, where the host hands over control in one tap", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlHolder: "me", participants: twoPeople });
  const { container } = render(<MultiplayerBar localSessionId={LOCAL_ID} touch />);
  fireEvent.click(container.querySelector("[data-multiplayer-people]")!);
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-participant-row="g1"] [data-participant-quick="give-control"]')!);
  expect(h.grant).toHaveBeenCalledWith(LOCAL_ID, "g1");
  expect(document.querySelector('[data-participant-row="me"] [data-participant-quick]')).toBeNull();
});

test("on touch removing someone goes through a confirmation", () => {
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlHolder: "me", participants: twoPeople });
  const { container } = render(<MultiplayerBar localSessionId={LOCAL_ID} touch />);
  fireEvent.click(container.querySelector("[data-multiplayer-people]")!);
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-participant-row="g1"] button')!);
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-participant-action="remove"]')!);
  expect(h.remove).not.toHaveBeenCalled();
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-participant-action="remove-confirm"]')!);
  expect(h.remove).toHaveBeenCalledWith(LOCAL_ID, "g1");
});

test("the open menu names who it acts on and the clicked avatar stays marked", () => {
  useTeamStore.setState({ membersByTeam: { t1: [{ user_id: "g1", member_name: "Rey", handle: "guest-handle" }] as never } });
  state.connections[LOCAL_ID] = mk({ role: "host", myUserId: "me", controlHolder: "me", participants: twoPeople });
  render(<MultiplayerBar localSessionId={LOCAL_ID} />);
  const avatar = screen.getByRole("button", { name: "Rey" });
  expect(avatar.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(avatar);
  expect(avatar.getAttribute("aria-expanded")).toBe("true");
  const header = document.querySelector("[data-menu-header]")!;
  expect(header.textContent).toContain("Rey");
  expect(header.textContent).toContain("@guest-handle");
});
