import { test, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  currentJwt: vi.fn(async (): Promise<string | null> => "jwt-2"),
  fetchAuth: vi.fn(async (_url: string): Promise<Response> => new Response("{}", { status: 200 })),
}));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/authTokens", async (orig) => ({ ...(await orig<object>()), currentJwt: h.currentJwt }));
vi.mock("@/services/authFetch", async (orig) => ({ ...(await orig<object>()), fetchAuth: h.fetchAuth }));

import {
  openWebSocket,
  appendSessionOutputBuffer,
  decryptData,
  drainSessionOutputBuffer,
  encryptData,
  importSessionKey,
  RECONNECTING_NOTICE_MS,
} from "./multiplayerService";

class MockWS {
  static last: MockWS;
  static all: MockWS[] = [];
  static OPEN = 1;
  readyState = MockWS.OPEN;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(public url: string) {
    MockWS.last = this;
    MockWS.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  admit() {
    return this.onmessage!({ data: JSON.stringify({ type: "participant_list", participants: [] }) });
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}
vi.stubGlobal("WebSocket", MockWS as unknown as typeof WebSocket);

const noopCallbacks = () => ({
  onOutput: vi.fn(),
  onInput: vi.fn(),
  onControlUpdate: vi.fn(),
  onParticipantJoined: vi.fn(),
  onParticipantLeft: vi.fn(),
  onParticipantList: vi.fn(),
  onSessionEnded: vi.fn(),
});

const key = () => importSessionKey(new Uint8Array(32).fill(4));

beforeEach(() => {
  MockWS.last = undefined as unknown as MockWS;
  MockWS.all = [];
  h.currentJwt.mockReset().mockResolvedValue("jwt-2");
  h.fetchAuth.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// This test exists to stop the email leak being reintroduced. The WebSocket
// used to carry a client-supplied display_name that every call site filled
// with the user's own email address, so a stranger admitted by knock learned
// everyone's real address. The name is resolved server-side now; this proves
// openWebSocket itself sends no identity parameter on the URL or in any sent
// frame (below). The two call sites that used to feed it an identity string —
// teamSessionStore's attachAsHost and joinSession — are covered by dedicated
// "no identity string reaches openWebSocket" tests in teamSessionStore.test.ts,
// which assert the full argument list, not just the call-site's own signature.
test("openWebSocket's URL carries only the token and the resume flag, no display_name or any other parameter", async () => {
  openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks());
  expect(MockWS.last.url).toBe("wss://s/v1/terminal-sessions/sid/ws?token=jwt&resume=1");
});

test("openWebSocket rewrites https->wss and appends invite_token", async () => {
  openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks(), "tok");
  expect(MockWS.last.url).toMatch(/^wss:\/\/s\/v1\/terminal-sessions\/sid\/ws\?/);
  expect(MockWS.last.url).toContain("invite_token=tok");
});

test("sent frames never carry an identity string", async () => {
  const conn = openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks());
  await conn.sendOutput(new Uint8Array([1]));
  await conn.sendInput(new Uint8Array([2]));
  conn.requestControl();
  conn.grantControl("u9");
  conn.revokeControl();
  conn.releaseControl();
  conn.removeParticipant("u9");

  expect(MockWS.last.sent.length).toBeGreaterThan(0);
  for (const frame of MockWS.last.sent) {
    expect(frame).not.toContain("display_name");
    expect(frame).not.toContain("@"); // no raw or encoded email in any frame
  }
});

test("a participant is named by the handle the server resolved", async () => {
  const cb = noopCallbacks();
  openWebSocket("https://s", "sid", "jwt", await key(), cb);
  const fire = (msg: unknown) => MockWS.last.onmessage!({ data: JSON.stringify(msg) });

  fire({ type: "control_update", holder: "u1", requester: "u2" });
  fire({ type: "participant_joined", user_id: "u3", handle: "merry-quartz-2597" });
  fire({ type: "participant_left", user_id: "u3" });
  fire({ type: "participant_list", participants: [{ user_id: "u1", handle: "A" }] });
  fire({ type: "session_ended" });

  expect(cb.onControlUpdate).toHaveBeenCalledWith("u1", "u2");
  expect(cb.onParticipantJoined).toHaveBeenCalledWith({ user_id: "u3", handle: "merry-quartz-2597" });
  expect(cb.onParticipantLeft).toHaveBeenCalledWith("u3");
  expect(cb.onParticipantList).toHaveBeenCalledWith([{ user_id: "u1", handle: "A" }]);
  expect(cb.onSessionEnded).toHaveBeenCalledTimes(1);

  fire({ type: "session_ended", reason: "removed" });
  expect(cb.onSessionEnded).toHaveBeenLastCalledWith("removed");
});

test("removal and release frames carry only the type and a user id", async () => {
  const conn = openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks());
  conn.removeParticipant("u9");
  conn.releaseControl();
  expect(MockWS.last.sent.slice(-2).map((f) => JSON.parse(f))).toEqual([
    { type: "remove_participant", target_user_id: "u9" },
    { type: "release_control" },
  ]);
});

test("output messages are decrypted before reaching onOutput", async () => {
  const cb = noopCallbacks();
  const k = await key();
  openWebSocket("https://s", "sid", "jwt", k, cb);
  const payload = new TextEncoder().encode("terminal bytes");
  const encrypted = await encryptData(k, payload);
  await MockWS.last.onmessage!({ data: JSON.stringify({ type: "output", data: encrypted }) });
  // jsdom TextEncoder produces a cross-realm Uint8Array; toHaveBeenCalledWith's
  // deep-equal fails on that, so compare plain arrays of byte values instead.
  expect(Array.from(cb.onOutput.mock.calls[0][0] as Uint8Array)).toEqual(Array.from(payload));
});

test("input messages reach onInput decrypted, with their sender", async () => {
  const cb = noopCallbacks();
  const k = await key();
  openWebSocket("https://s", "sid", "jwt", k, cb);
  const encrypted = await encryptData(k, new Uint8Array([0x6c, 0x73]));
  await MockWS.last.onmessage!({ data: JSON.stringify({ type: "input", from: "u2", data: encrypted }) });
  const [data, from] = cb.onInput.mock.calls[0] as [Uint8Array, string];
  expect([Array.from(data), from]).toEqual([[0x6c, 0x73], "u2"]);
});

test("malformed message JSON is swallowed", async () => {
  const cb = noopCallbacks();
  openWebSocket("https://s", "sid", "jwt", await key(), cb);
  await MockWS.last.onmessage!({ data: "not-json{" });
  expect(cb.onOutput).not.toHaveBeenCalled();
});

test("sendOutput encrypts, send is suppressed when socket not open", async () => {
  const conn = openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks());
  await conn.sendOutput(new Uint8Array([1, 2, 3]));
  expect(MockWS.last.sent).toHaveLength(1);
  expect(JSON.parse(MockWS.last.sent[0]).type).toBe("output");

  MockWS.last.readyState = 3; // CLOSED
  conn.requestControl();
  expect(MockWS.last.sent).toHaveLength(1); // suppressed
});

test("initial snapshot is encrypted and sent on open", async () => {
  const k = await key();
  openWebSocket("https://s", "sid", "jwt", k, noopCallbacks(), undefined, new Uint8Array([5, 5]));
  await MockWS.last.onopen!();
  expect(MockWS.last.sent).toHaveLength(1);
  expect(JSON.parse(MockWS.last.sent[0]).type).toBe("output");
});

test("output buffer evicts oldest chunks past 64KB and drains in order", () => {
  appendSessionOutputBuffer("s1", new Uint8Array([1, 2]));
  appendSessionOutputBuffer("s1", new Uint8Array([3]));
  // toEqual on Uint8Array breaks cross-realm under jsdom; compare byte arrays.
  expect(Array.from(drainSessionOutputBuffer("s1")!)).toEqual([1, 2, 3]);
  expect(drainSessionOutputBuffer("s1")).toBeNull(); // cleared after drain

  appendSessionOutputBuffer("s2", new Uint8Array(40 * 1024).fill(9));
  appendSessionOutputBuffer("s2", new Uint8Array(40 * 1024).fill(8)); // pushes total > 64KB, evicts first
  const drained = drainSessionOutputBuffer("s2")!;
  expect(drained.length).toBeLessThanOrEqual(64 * 1024);
});

test("key_request reaches the host with the guest's id, key_ready reaches the guest", async () => {
  const cb = { ...noopCallbacks(), onKeyRequest: vi.fn(), onKeyReady: vi.fn() };
  openWebSocket("https://s", "sid", "jwt", await key(), cb);
  await MockWS.last.onmessage!({ data: JSON.stringify({ type: "key_request", user_id: "guest-1" }) });
  await MockWS.last.onmessage!({ data: JSON.stringify({ type: "key_ready" }) });
  expect(cb.onKeyRequest).toHaveBeenCalledWith("guest-1");
  expect(cb.onKeyReady).toHaveBeenCalledTimes(1);
});

test("output that arrives before a pending key is held and delivered in order once it resolves", async () => {
  const cb = noopCallbacks();
  const k = await key();
  let resolveKey: (k: Uint8Array) => void = () => {};
  openWebSocket("https://s", "sid", "jwt", new Promise<Uint8Array>((r) => { resolveKey = r; }), cb);
  const frames = [[1], [2], [3]].map(async (bytes) => encryptData(k, new Uint8Array(bytes)));
  const delivered = (await Promise.all(frames)).map((data) =>
    MockWS.last.onmessage!({ data: JSON.stringify({ type: "output", data }) }),
  );
  expect(cb.onOutput).not.toHaveBeenCalled();

  resolveKey(k);
  await Promise.all(delivered);
  expect(cb.onOutput.mock.calls.map(([d]) => Array.from(d as Uint8Array))).toEqual([[1], [2], [3]]);
});

const settle = () => vi.advanceTimersByTimeAsync(0);

async function openAdmitted(cb: ReturnType<typeof noopCallbacks> = noopCallbacks(), inviteToken?: string) {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const conn = openWebSocket("https://s", "sid", "jwt", await key(), cb, inviteToken);
  await MockWS.last.admit();
  return { conn, cb };
}

async function nextSocketAfter(ms: number) {
  const count = MockWS.all.length;
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(MockWS.all).toHaveLength(count);
  await vi.advanceTimersByTimeAsync(1);
  await settle();
  expect(MockWS.all).toHaveLength(count + 1);
}

const fire = (msg: unknown) => MockWS.last.onmessage!({ data: JSON.stringify(msg) });

test("url carries resume 1", async () => {
  await openAdmitted(noopCallbacks(), "tok");
  MockWS.last.drop(1012);
  await nextSocketAfter(500);

  for (const socket of MockWS.all) {
    expect(new URL(socket.url).searchParams.get("resume")).toBe("1");
    expect(new URL(socket.url).searchParams.get("invite_token")).toBe("tok");
  }
});

test("reconnects on 1012 with backoff", async () => {
  await openAdmitted();

  MockWS.last.drop(1012);
  await nextSocketAfter(500);
  for (const delay of [1_000, 2_000, 4_000, 8_000, 10_000, 10_000]) {
    MockWS.last.drop(1012);
    await settle();
    await nextSocketAfter(delay);
  }
});

test.each([1001, 1006, 1005])("reconnects on a going-away or abnormal close (%i)", async (code) => {
  const { cb } = await openAdmitted();

  MockWS.last.drop(code);
  await nextSocketAfter(500);
  await MockWS.last.admit();

  expect(cb.onSessionEnded).not.toHaveBeenCalled();
});

test("a socket that rejoins redraws the replayed history instead of appending it", async () => {
  const k = await key();
  const { cb } = await openAdmitted();
  MockWS.last.drop(1012);
  await nextSocketAfter(500);

  await MockWS.last.admit();
  await fire({ type: "output", data: await encryptData(k, new Uint8Array([7])) });
  await fire({ type: "output", data: await encryptData(k, new Uint8Array([8])) });

  expect(cb.onOutput.mock.calls.map(([d]) => Array.from(d as Uint8Array))).toEqual([[0x1b, 0x63], [7], [8]]);
});

test("stops on session ended frame", async () => {
  const { cb } = await openAdmitted();

  await fire({ type: "session_ended", reason: "removed" });
  MockWS.last.drop(1012);
  await vi.advanceTimersByTimeAsync(120_000);

  expect(MockWS.all).toHaveLength(1);
  expect(cb.onSessionEnded).toHaveBeenCalledOnce();
  expect(cb.onSessionEnded).toHaveBeenCalledWith("removed");
});

test.each([4404, 4403])("stops on %i", async (code) => {
  const { cb } = await openAdmitted();

  MockWS.last.drop(code);
  await vi.advanceTimersByTimeAsync(120_000);

  expect(MockWS.all).toHaveLength(1);
  expect(cb.onSessionEnded).toHaveBeenCalledOnce();
});

test("stops when the rest check says the session is gone", async () => {
  h.fetchAuth.mockImplementation(async (url: string) =>
    url.endsWith("/my-key") ? new Response(null, { status: 404 }) : new Response("[]", { status: 200 }));
  const { cb } = await openAdmitted();
  MockWS.last.drop(1012);
  await nextSocketAfter(500);

  MockWS.last.drop(1006);
  await settle();

  expect(h.fetchAuth.mock.calls.map(([url]) => url)).toEqual([
    "https://s/v1/terminal-sessions/sid/my-key",
    "https://s/v1/terminal-sessions",
  ]);
  expect(cb.onSessionEnded).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(MockWS.all).toHaveLength(2);
});

test("a host the key route does not know is kept going while the listing still shows the session", async () => {
  h.fetchAuth.mockImplementation(async (url: string) =>
    url.endsWith("/my-key")
      ? new Response(null, { status: 404 })
      : new Response(JSON.stringify([{ id: "sid" }]), { status: 200 }));
  const { cb } = await openAdmitted();
  MockWS.last.drop(1012);
  await nextSocketAfter(500);

  MockWS.last.drop(1006);
  await settle();
  await nextSocketAfter(1_000);

  expect(cb.onSessionEnded).not.toHaveBeenCalled();
});

test("keeps trying when the rest check has no network", async () => {
  h.fetchAuth.mockRejectedValue(new Error("error sending request"));
  const { cb } = await openAdmitted();
  MockWS.last.drop(1012);
  await nextSocketAfter(500);

  for (const delay of [1_000, 2_000, 4_000]) {
    MockWS.last.drop(1006);
    await settle();
    await nextSocketAfter(delay);
  }

  expect(h.fetchAuth).toHaveBeenCalledTimes(3);
  expect(cb.onSessionEnded).not.toHaveBeenCalled();
});

async function failEveryAttemptFor(ms: number, cb: ReturnType<typeof noopCallbacks>) {
  const start = Date.now();
  let seen = MockWS.all.length;
  while (cb.onSessionEnded.mock.calls.length === 0 && Date.now() - start < ms) {
    await vi.advanceTimersByTimeAsync(100);
    if (MockWS.all.length > seen) {
      seen = MockWS.all.length;
      MockWS.last.drop(1006);
      await settle();
    }
  }
  return Date.now() - start;
}

test("stops after 60 seconds of failures when the rest check cannot reach the server", async () => {
  h.fetchAuth.mockRejectedValue(new Error("error sending request"));
  const { cb } = await openAdmitted();
  MockWS.last.drop(1012);

  const endedAfter = await failEveryAttemptFor(120_000, cb);

  expect(endedAfter).toBeGreaterThanOrEqual(60_000);
  expect(endedAfter).toBeLessThan(70_000);
  const sockets = MockWS.all.length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(MockWS.all).toHaveLength(sockets);
});

test("keeps retrying past 60 seconds while the rest check says the session is live", async () => {
  const { cb } = await openAdmitted();
  MockWS.last.drop(1012);

  await failEveryAttemptFor(180_000, cb);

  expect(cb.onSessionEnded).not.toHaveBeenCalled();
  expect(MockWS.all.length).toBeGreaterThan(15);
});

test("time asleep in a suspend does not count toward the 60 seconds", async () => {
  h.fetchAuth.mockRejectedValue(new Error("error sending request"));
  const { cb } = await openAdmitted();
  MockWS.last.drop(1012);

  vi.setSystemTime(Date.now() + 5 * 60_000);
  await vi.advanceTimersByTimeAsync(500);
  await settle();
  MockWS.last.drop(1006);
  await settle();

  expect(cb.onSessionEnded).not.toHaveBeenCalled();
  await nextSocketAfter(1_000);
});

test("close by the app never reconnects", async () => {
  const { conn, cb } = await openAdmitted();
  const socket = MockWS.last;

  conn.close();
  socket.drop(1006);
  await vi.advanceTimersByTimeAsync(120_000);

  expect(socket.closed).toBe(true);
  expect(MockWS.all).toHaveLength(1);
  expect(cb.onSessionEnded).not.toHaveBeenCalled();
});

test("close by the app cancels a pending retry and a pending rest check", async () => {
  let answer: (res: Response) => void = () => {};
  h.fetchAuth.mockImplementation(() => new Promise<Response>((r) => { answer = r; }));
  const { conn, cb } = await openAdmitted();
  MockWS.last.drop(1012);
  await nextSocketAfter(500);
  MockWS.last.drop(1006);
  await settle();

  conn.close();
  answer(new Response("{}", { status: 200 }));
  await vi.advanceTimersByTimeAsync(120_000);

  expect(MockWS.all).toHaveLength(2);
  expect(cb.onSessionEnded).not.toHaveBeenCalled();
});

test("refreshes an expired jwt before reconnecting", async () => {
  h.currentJwt.mockResolvedValue("fresh-jwt");
  await openAdmitted();

  MockWS.last.drop(1012);
  await nextSocketAfter(500);

  expect(h.currentJwt).toHaveBeenCalledOnce();
  expect(new URL(MockWS.last.url).searchParams.get("token")).toBe("fresh-jwt");
});

test("the host sends initial snapshot only on the first open", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks(), undefined, new Uint8Array([5, 5]));
  const first = MockWS.last;
  await first.onopen!();
  await first.admit();

  first.drop(1012);
  await nextSocketAfter(500);
  await MockWS.last.onopen!();

  expect(first.sent).toHaveLength(1);
  expect(MockWS.last.sent).toHaveLength(0);
});

test("a first socket refused before admission leaves the pre-share output for the next one", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks(), undefined, new Uint8Array([5, 5]));
  const refused = MockWS.last;
  await refused.onopen!();

  refused.drop(1012);
  await settle();
  await nextSocketAfter(500);
  await MockWS.last.onopen!();

  expect(MockWS.last.sent).toHaveLength(1);
  expect(JSON.parse(MockWS.last.sent[0]).type).toBe("output");
});

test("the host answers snapshot request with a reset and serialized state", async () => {
  const k = await key();
  const cb = { ...noopCallbacks(), onSnapshotRequest: vi.fn(async () => "\x1b[1mstate") };
  openWebSocket("https://s", "sid", "jwt", k, cb);

  await fire({ type: "snapshot_request" });

  const frame = JSON.parse(MockWS.last.sent[MockWS.last.sent.length - 1]);
  expect(frame.type).toBe("snapshot");
  expect(new TextDecoder().decode(await decryptData(k, frame.data))).toBe("\x1bc\x1b[1mstate");
});

test("a guest never sends a snapshot", async () => {
  openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks());

  await fire({ type: "snapshot_request" });

  expect(MockWS.last.sent).toEqual([]);
});

test("reconnecting shows only after 3 seconds and clears on reopen", async () => {
  const cb = { ...noopCallbacks(), onReconnecting: vi.fn() };
  await openAdmitted(cb);

  MockWS.last.drop(1012);
  await nextSocketAfter(500);
  await MockWS.last.admit();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(cb.onReconnecting).not.toHaveBeenCalled();

  MockWS.last.drop(1012);
  await vi.advanceTimersByTimeAsync(RECONNECTING_NOTICE_MS - 1);
  expect(cb.onReconnecting).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(cb.onReconnecting).toHaveBeenLastCalledWith(true);

  await MockWS.last.admit();
  expect(cb.onReconnecting).toHaveBeenLastCalledWith(false);
  expect(cb.onReconnecting).toHaveBeenCalledTimes(2);
});

test("a guest shows reconnecting 3 seconds after host away and clears on host back", async () => {
  const cb = { ...noopCallbacks(), onReconnecting: vi.fn() };
  await openAdmitted(cb);

  await fire({ type: "host_away" });
  await vi.advanceTimersByTimeAsync(1_000);
  await fire({ type: "host_back" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(cb.onReconnecting).not.toHaveBeenCalled();

  await fire({ type: "host_away" });
  await vi.advanceTimersByTimeAsync(RECONNECTING_NOTICE_MS);
  expect(cb.onReconnecting).toHaveBeenLastCalledWith(true);

  await fire({ type: "host_back" });
  expect(cb.onReconnecting).toHaveBeenLastCalledWith(false);
  expect(cb.onReconnecting).toHaveBeenCalledTimes(2);
});
