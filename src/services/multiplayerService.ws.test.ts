import { test, expect, vi, beforeEach } from "vitest";

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));

import {
  openWebSocket,
  appendSessionOutputBuffer,
  drainSessionOutputBuffer,
  encryptData,
  importSessionKey,
} from "./multiplayerService";

class MockWS {
  static last: MockWS;
  static OPEN = 1;
  readyState = MockWS.OPEN;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) {
    MockWS.last = this;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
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
test("openWebSocket's URL carries only the token, no display_name or any other parameter", async () => {
  openWebSocket("https://s", "sid", "jwt", await key(), noopCallbacks());
  expect(MockWS.last.url).toBe("wss://s/v1/terminal-sessions/sid/ws?token=jwt");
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
