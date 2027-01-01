import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  appFetch: vi.fn(),
  load: vi.fn(async () => undefined),
  addMemberById: vi.fn(async () => {}),
  openUrl: vi.fn(async (_url: string) => {}),
  seats: { usedSeats: 2, totalSeats: 3 } as { usedSeats: number | null; totalSeats: number | null },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: h.openUrl }));
vi.mock("@/services/http", () => ({ appFetch: h.appFetch }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: { used?: number }) => (k.endsWith("errorSeatsBelowMembers") ? `${k}:${o?.used}` : k),
  }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/stores/subscriptionStore", () => ({
  useSubscriptionStore: Object.assign(
    () => h.seats,
    { getState: () => ({ ...h.seats, load: h.load }) },
  ),
}));
vi.mock("@/stores/teamStore", () => ({
  useTeamStore: (selector: (s: { addMemberById: typeof h.addMemberById }) => unknown) =>
    selector({ addMemberById: h.addMemberById }),
}));

import BuySeatsModal from "./BuySeatsModal";

const props = {
  teamId: "t1",
  pendingUser: null as { user_id: string; handle: string } | null,
  pendingRole: "member",
  onClose: vi.fn(),
  onSuccess: vi.fn(),
};

function connected() {
  h.invoke.mockImplementation(async (_c: string, a: { key: string }) =>
    ({ server_url: "https://s", jwt: "jwt" }[a.key] ?? null));
}

/** The button waits for the seat count that is loaded when the dialog opens. */
async function buy() {
  const button = screen.getByText("settings.account.buySeats.buyAndInvite").closest("button")!;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}

function paymentRequired() {
  connected();
  h.appFetch.mockResolvedValue({ ok: false, status: 402, json: async () => ({ error: "PAYMENT_REQUIRED", invoice_url: "https://invoice.stripe.com/i/1" }) });
}

beforeEach(() => {
  [h.invoke, h.appFetch, h.load, h.addMemberById].forEach((m) => m.mockReset());
  h.seats = { usedSeats: 2, totalSeats: 3 };
  h.load.mockResolvedValue(undefined);
  h.addMemberById.mockResolvedValue(undefined);
  h.openUrl.mockReset().mockResolvedValue(undefined);
  props.onClose = vi.fn();
  props.onSuccess = vi.fn();
});
afterEach(() => cleanup());

test("stepper floors additionalSeats at 1", () => {
  render(<BuySeatsModal {...props} />);
  const dec = screen.getByText("−");
  fireEvent.click(dec);
  fireEvent.click(dec); // still 1
  expect(screen.getByText("1")).toBeTruthy();
});

test("success without pendingUser: POST /billing/seats, load, onSuccess, NO addMember", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  render(<BuySeatsModal {...props} />);
  await buy();
  await waitFor(() => expect(props.onSuccess).toHaveBeenCalled());
  const [url, init] = h.appFetch.mock.calls[0];
  expect(url).toBe("https://s/v1/billing/seats");
  expect(JSON.parse(init.body)).toEqual({ seats: 4, invoice_immediately: true }); // totalSeats 3 + 1
  expect(h.load).toHaveBeenCalled();
  expect(h.addMemberById).not.toHaveBeenCalled();
});

test("success WITH pendingUser: also calls addMemberById(teamId, user, role)", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  render(<BuySeatsModal {...props} pendingUser={{ user_id: "u9", handle: "nimble-quail-9009" }} pendingRole="editor" />);
  await buy();
  await waitFor(() => expect(props.onSuccess).toHaveBeenCalled());
  expect(h.addMemberById).toHaveBeenCalledWith("t1", "u9", "editor", undefined, undefined);
});

test("pendingName is forwarded to addMemberById", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  render(<BuySeatsModal {...props} pendingUser={{ user_id: "u9", handle: "nimble-quail-9009" }} pendingRole="editor" pendingName="Jan" />);
  await buy();
  await waitFor(() => expect(props.onSuccess).toHaveBeenCalled());
  expect(h.addMemberById).toHaveBeenCalledWith("t1", "u9", "editor", "Jan", undefined);
});

test("not connected (no jwt) → shows errorNotConnected, no fetch, no onSuccess", async () => {
  h.invoke.mockImplementation(async (_c: string, a: { key: string }) => (a.key === "server_url" ? "https://s" : null));
  render(<BuySeatsModal {...props} />);
  await buy();
  expect(await screen.findByText("settings.account.buySeats.errorNotConnected")).toBeTruthy();
  expect(h.appFetch).not.toHaveBeenCalled();
  expect(props.onSuccess).not.toHaveBeenCalled();
});

test("404 → errorNoSubscription", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
  render(<BuySeatsModal {...props} />);
  await buy();
  expect(await screen.findByText("settings.account.buySeats.errorNoSubscription")).toBeTruthy();
  expect(props.onSuccess).not.toHaveBeenCalled();
});

test("other non-ok → errorUpdateSeats", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
  render(<BuySeatsModal {...props} />);
  await buy();
  expect(await screen.findByText("settings.account.buySeats.errorUpdateSeats")).toBeTruthy();
});

test("422 SEATS_BELOW_MEMBERS → errorSeatsBelowMembers with the server's member count", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: false, status: 422, json: async () => ({ error: "SEATS_BELOW_MEMBERS", used: 5 }) });
  render(<BuySeatsModal {...props} />);
  await buy();
  expect(await screen.findByText("settings.account.buySeats.errorSeatsBelowMembers:5")).toBeTruthy();
  expect(props.onSuccess).not.toHaveBeenCalled();
});

test("422 with another code keeps the generic errorUpdateSeats", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: false, status: 422, json: async () => ({ error: "OTHER" }) });
  render(<BuySeatsModal {...props} />);
  await buy();
  expect(await screen.findByText("settings.account.buySeats.errorUpdateSeats")).toBeTruthy();
});

test("402 with an invoice opens it, and the button opens it again instead of buying twice", async () => {
  paymentRequired();
  h.openUrl.mockRejectedValueOnce(new Error("no browser"));
  render(<BuySeatsModal {...props} pendingUser={{ user_id: "u9", handle: "nimble-quail-9009" }} />);
  await buy();
  expect(await screen.findByText("no browser")).toBeTruthy();
  fireEvent.click(screen.getByText("settings.account.buySeats.openInvoice"));
  expect(screen.queryByText("no browser")).toBeNull();
  expect(screen.getByText("settings.account.buySeats.paymentOpen")).toBeTruthy();
  expect(h.openUrl.mock.calls).toEqual([["https://invoice.stripe.com/i/1"], ["https://invoice.stripe.com/i/1"]]);
  expect(h.appFetch).toHaveBeenCalledTimes(1);
  expect(h.addMemberById).not.toHaveBeenCalled();
  expect(props.onSuccess).not.toHaveBeenCalled();
});

test("back from paying: the new seats are found and the invite goes out without buying again", async () => {
  paymentRequired();
  render(<BuySeatsModal {...props} pendingUser={{ user_id: "u9", handle: "nimble-quail-9009" }} />);
  await buy();
  await screen.findByText("settings.account.buySeats.openInvoice");

  // Not paid yet: looking again changes nothing.
  h.load.mockClear();
  // The focus listener is added a moment after the button shows.
  await waitFor(() => {
    fireEvent.focus(window);
    expect(h.load).toHaveBeenCalledTimes(1);
  });
  expect(screen.getByText("settings.account.buySeats.openInvoice")).toBeTruthy();

  h.load.mockImplementation(async () => {
    h.seats = { usedSeats: 2, totalSeats: 4 };
    return undefined;
  });
  fireEvent.focus(window);
  fireEvent.click(await screen.findByText("settings.account.buySeats.continue"));
  await waitFor(() => expect(props.onSuccess).toHaveBeenCalled());
  expect(screen.getByText("settings.account.buySeats.paymentDone")).toBeTruthy();
  expect(h.addMemberById).toHaveBeenCalledWith("t1", "u9", "member", undefined, undefined);
  expect(h.appFetch).toHaveBeenCalledTimes(1);
});

test("seats bought but the invite failed: trying again only sends the invite", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  h.addMemberById.mockRejectedValueOnce(new Error("offline"));
  render(<BuySeatsModal {...props} pendingUser={{ user_id: "u9", handle: "nimble-quail-9009" }} />);
  await buy();
  expect(await screen.findByText("offline")).toBeTruthy();
  fireEvent.click(await screen.findByText("settings.account.buySeats.continue"));
  await waitFor(() => expect(props.onSuccess).toHaveBeenCalled());
  expect(h.addMemberById).toHaveBeenCalledTimes(2);
  expect(h.appFetch).toHaveBeenCalledTimes(1);
});

test("a known but outdated seat count is refreshed before buying", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  h.load.mockImplementation(async () => {
    h.seats = { usedSeats: 3, totalSeats: 6 };
    return undefined;
  });
  render(<BuySeatsModal {...props} />);
  await buy();
  await waitFor(() => expect(h.appFetch).toHaveBeenCalled());
  expect(JSON.parse(h.appFetch.mock.calls[0][1].body).seats).toBe(7);
});

test.each([
  ["no invoice", {}],
  ["an address that isn't https", { error: "PAYMENT_REQUIRED", invoice_url: "file:///etc/passwd" }],
])("402 with %s keeps the generic errorUpdateSeats", async (_what, body) => {
  connected();
  h.appFetch.mockResolvedValue({ ok: false, status: 402, json: async () => body });
  render(<BuySeatsModal {...props} />);
  await buy();
  expect(await screen.findByText("settings.account.buySeats.errorUpdateSeats")).toBeTruthy();
  expect(h.openUrl).not.toHaveBeenCalled();
});

test("unknown seat count: reloads it, and buying stays off with a reason until it is known", async () => {
  connected();
  h.seats = { usedSeats: null, totalSeats: null };
  render(<BuySeatsModal {...props} />);
  expect(await screen.findByText("members.invite.seatsUnknown")).toBeTruthy();
  expect(h.load).toHaveBeenCalledTimes(1);
  const buy = screen.getByText("settings.account.buySeats.buyAndInvite").closest("button")!;
  expect(buy.disabled).toBe(true);
  fireEvent.click(buy);
  expect(h.appFetch).not.toHaveBeenCalled();
  expect(screen.queryByText("settings.account.buySeats.seatsTotal")).toBeNull();
});

test("retry finds the seat count: buying adds to the real total", async () => {
  connected();
  h.appFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  h.seats = { usedSeats: null, totalSeats: null };
  render(<BuySeatsModal {...props} />);
  const retry = await screen.findByText("settings.account.sessions.retry");
  h.load.mockImplementation(async () => {
    h.seats = { usedSeats: 10, totalSeats: 10 };
    return undefined;
  });
  fireEvent.click(retry);
  await screen.findByText("settings.account.buySeats.seatsTotal");
  await buy();
  await waitFor(() => expect(h.appFetch).toHaveBeenCalled());
  expect(JSON.parse(h.appFetch.mock.calls[0][1].body).seats).toBe(11);
});
