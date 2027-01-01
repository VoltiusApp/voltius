// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn(async () => undefined), Channel: class { onmessage = () => {}; } }));
vi.mock("@/services/sftpTarget", () => ({ prepareSshDial: vi.fn() }));
vi.mock("@/services/credentials", () => ({ resolveGatewayCredentials: vi.fn(async () => undefined) }));
vi.mock("@/services/authPrompt", () => ({ withConnectPrompts: vi.fn() }));
vi.mock("@/utils/clipboard", () => ({ readClipboard: vi.fn(), writeClipboard: vi.fn() }));
const h = vi.hoisted(() => ({ markError: vi.fn(), markDisconnected: vi.fn(), sessionClosed: vi.fn() }));
vi.mock("@/stores/sessionStore", () => ({ useSessionStore: { getState: () => ({ markError: h.markError, markDisconnected: h.markDisconnected }) } }));
vi.mock("@/stores/reconnectBackoff", () => ({ sessionClosed: h.sessionClosed }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/services/appToast", () => ({ appToast: vi.fn() }));
type Report = (p: { transferred: number; total: number }) => void;
const files = vi.hoisted(() => ({
  progress: null as null | ((p: { transferred: number; total: number }) => void),
  rerun: null as null | ((tid: string, report: Report) => Promise<void>),
  report: vi.fn(),
  cancel: vi.fn(() => true),
  opts: null as unknown,
  stageContentFiles: vi.fn(),
  clearStaged: vi.fn(async () => {}),
  transfers: [] as { id: string; skipped?: string[] }[],
}));
vi.mock("@/services/sftp", () => ({
  onTransferProgress: vi.fn(async (_tid: string, cb: (p: { transferred: number; total: number }) => void) => {
    files.progress = cb;
    return () => {};
  }),
}));
vi.mock("@/services/uploads", () => ({ stageContentFiles: files.stageContentFiles, clearStaged: files.clearStaged }));
vi.mock("@/stores/transferQueueStore", () => ({
  useTransferQueueStore: {
    getState: () => ({
      transfers: files.transfers,
      cancelTransfer: files.cancel,
      runTransfer: async (_l: string, _d: string, fn: (tid: string, report: Report) => Promise<void>, done?: () => void, _a?: unknown, _o?: unknown, opts?: unknown) => {
        files.opts = opts;
        files.rerun = fn;
        await fn("tid-1", files.report).then(() => done?.(), () => {});
      },
    }),
  },
}));

import { invoke } from "@/lib/invoke";
import { readClipboard, writeClipboard } from "@/utils/clipboard";
import { appToast } from "@/services/appToast";
import { prepareSshDial } from "@/services/sftpTarget";
import { resolveGatewayCredentials } from "@/services/credentials";
import { withConnectPrompts } from "@/services/authPrompt";
import type { Connection } from "@/types";
import { onTransferProgress } from "@/services/sftp";
import { BackendError } from "@/services/backendErrors";
import { AUTO_FETCH_MAX_BYTES } from "@/lib/desktop/remoteFiles";
import { DesktopSession, desktopClose, disconnectDesktop, frameBytes, getDesktop, openDesktop, parseFrame, remoteSize, unencrypted, type DesktopOpened } from "./remoteDesktop";

interface TestRect { x: number; y: number; w: number; h: number; fill?: number }

function encode(rects: TestRect[], { tag = 0, count = rects.length, width = 640, height = 480 } = {}): Uint8Array<ArrayBuffer> {
  const size = 7 + rects.reduce((n, r) => n + 8 + r.w * r.h * 4, 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, tag);
  view.setUint16(1, width, true);
  view.setUint16(3, height, true);
  view.setUint16(5, count, true);
  let at = 7;
  for (const r of rects) {
    view.setUint16(at, r.x, true);
    view.setUint16(at + 2, r.y, true);
    view.setUint16(at + 4, r.w, true);
    view.setUint16(at + 6, r.h, true);
    at += 8;
    bytes.fill(r.fill ?? 0, at, at + r.w * r.h * 4);
    at += r.w * r.h * 4;
  }
  return bytes;
}

describe("parseFrame", () => {
  it("reads every rect with its RGBA bytes", () => {
    const { rects } = parseFrame(encode([{ x: 1, y: 2, w: 3, h: 4, fill: 7 }, { x: 300, y: 65535, w: 1, h: 1, fill: 9 }]))!;
    expect(rects.map(({ x, y, w, h }) => ({ x, y, w, h }))).toEqual([
      { x: 1, y: 2, w: 3, h: 4 },
      { x: 300, y: 65535, w: 1, h: 1 },
    ]);
    expect(rects[0].data.length).toBe(3 * 4 * 4);
    expect([...new Set(rects[0].data)]).toEqual([7]);
    expect([...rects[1].data]).toEqual([9, 9, 9, 9]);
  });

  it("reads little-endian header fields", () => {
    const bytes = encode([{ x: 0x0102, y: 0x0304, w: 1, h: 1 }], { width: 0x0506, height: 0x0708 });
    expect([...bytes.subarray(1, 11)]).toEqual([0x06, 0x05, 0x08, 0x07, 1, 0, 0x02, 0x01, 0x04, 0x03]);
    const frame = parseFrame(bytes)!;
    expect(frame).toMatchObject({ width: 0x0506, height: 0x0708 });
    expect(frame.rects[0]).toMatchObject({ x: 0x0102, y: 0x0304 });
  });

  it("ignores a message with another tag", () => {
    expect(parseFrame(encode([{ x: 0, y: 0, w: 1, h: 1 }], { tag: 1 }))).toBeNull();
  });

  it("stops at a truncated rect and keeps the complete ones", () => {
    const whole = encode([{ x: 0, y: 0, w: 1, h: 1 }, { x: 5, y: 5, w: 2, h: 2 }]);
    const { rects } = parseFrame(whole.slice(0, whole.length - 1))!;
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({ x: 0, y: 0 });
  });

  it("stops when the count promises more rects than the message holds", () => {
    expect(parseFrame(encode([{ x: 0, y: 0, w: 1, h: 1 }], { count: 3 }))!.rects).toHaveLength(1);
  });

  it("skips empty rects without losing the next one", () => {
    const { rects } = parseFrame(encode([{ x: 0, y: 0, w: 0, h: 5 }, { x: 4, y: 4, w: 1, h: 1 }]))!;
    expect(rects.map((r) => r.x)).toEqual([4]);
  });

  it("parses a view into a larger buffer", () => {
    const frame = encode([{ x: 7, y: 8, w: 1, h: 1, fill: 3 }]);
    const padded = new Uint8Array(frame.length + 10);
    padded.set(frame, 5);
    const { rects } = parseFrame(padded.subarray(5, 5 + frame.length))!;
    expect(rects[0]).toMatchObject({ x: 7, y: 8 });
    expect([...rects[0].data]).toEqual([3, 3, 3, 3]);
  });

  it("returns nothing for a message shorter than its header", () => {
    expect(parseFrame(new Uint8Array([0, 1, 0, 1, 0, 0]))).toBeNull();
  });
});

describe("frameBytes", () => {
  it("accepts the raw channel body as an ArrayBuffer or a byte array", () => {
    expect([...frameBytes(new Uint8Array([0, 1, 2]).buffer)!]).toEqual([0, 1, 2]);
    expect([...frameBytes([0, 1, 2])!]).toEqual([0, 1, 2]);
    expect(frameBytes({ kind: "bell" })).toBeNull();
  });
});

describe("DesktopSession", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === command);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("sizes the surface from each frame, whatever order the resized event lands in", () => {
    const desk = new DesktopSession("s");
    desk.frames.onmessage(encode([{ x: 0, y: 0, w: 1, h: 1 }], { width: 40, height: 30 }));
    desk.events.onmessage({ kind: "resized", width: 20, height: 10 });
    expect(desk.state).toMatchObject({ width: 20, height: 10 });
    desk.frames.onmessage(encode([{ x: 30, y: 20, w: 1, h: 1 }], { width: 40, height: 30 }));
    desk.frames.onmessage(encode([{ x: 0, y: 0, w: 1, h: 1 }], { width: 20, height: 10 }));
    expect(desk.state).toMatchObject({ width: 20, height: 10 });
    desk.dispose();
  });

  it("a slow clipboard read does not hold back input", async () => {
    vi.mocked(readClipboard).mockReturnValueOnce(new Promise(() => {}));
    const desk = new DesktopSession("s");
    void desk.syncClipboard();
    desk.input([{ t: "pointer", x: 1, y: 2, buttons: 0 }]);
    await settle();
    expect(calls("desktop_input")).toHaveLength(1);
    desk.dispose();
  });

  it("sends a changed clipboard once", async () => {
    vi.mocked(readClipboard).mockResolvedValue("hi");
    const desk = new DesktopSession("s");
    await desk.syncClipboard();
    await desk.syncClipboard();
    await settle();
    expect(calls("desktop_clipboard")).toEqual([["desktop_clipboard", { sessionId: "s", text: "hi" }]]);
    desk.dispose();
  });

  it("warns instead of copying when the clipboard text is too large", () => {
    const desk = new DesktopSession("s");
    desk.events.onmessage({ kind: "clipboardTooLarge", bytes: 9 << 20 });
    expect(appToast).toHaveBeenCalledWith("warning", "desktop.clipboardTooLarge");
    expect(writeClipboard).not.toHaveBeenCalled();
    desk.dispose();
  });
});

describe("remoteSize", () => {
  it("asks for device pixels with an even width", () => {
    expect(remoteSize(1001, 700, 1)).toEqual({ width: 1000, height: 700, scale: 100 });
    expect(remoteSize(500.4, 300.2, 2)).toEqual({ width: 1000, height: 600, scale: 200 });
  });

  it("clamps tiny and huge panes", () => {
    expect(remoteSize(10, 10, 1)).toEqual({ width: 320, height: 200, scale: 100 });
    expect(remoteSize(9000, 9000, 2)).toEqual({ width: 8192, height: 8192, scale: 200 });
  });
});

describe("DesktopSession remote resize and view-only", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === command);
  const info: DesktopOpened = { width: 800, height: 600, name: "desk", security: "none", tunnelled: false };
  const key = { t: "key", code: "KeyA", key: "a", down: true } as const;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("resizes the remote once the server supports it, once per size, and falls back to fit when refused", async () => {
    const desk = new DesktopSession("s");
    desk.opened(info);
    desk.requestSize({ width: 1000, height: 700, scale: 125 });
    expect(desk.state).toMatchObject({ scale: "fit", canResize: false });

    desk.events.onmessage({ kind: "resizeSupported" });
    expect(desk.state).toMatchObject({ scale: "remote", canResize: true });
    desk.requestSize({ width: 1000, height: 700, scale: 125 });
    desk.requestSize({ width: 1000, height: 700, scale: 125 });
    desk.requestSize({ width: 800, height: 600, scale: 125 });
    await settle();
    expect(calls("desktop_resize")).toEqual([["desktop_resize", { sessionId: "s", width: 1000, height: 700, scale: 125 }]]);

    desk.events.onmessage({ kind: "resizeRejected" });
    expect(desk.state.scale).toBe("fit");
    desk.requestSize({ width: 1200, height: 700, scale: 125 });
    await settle();
    expect(calls("desktop_resize")).toHaveLength(1);

    desk.setScale("remote");
    desk.requestSize({ width: 1000, height: 700, scale: 125 });
    await settle();
    expect(calls("desktop_resize")).toHaveLength(2);
    desk.dispose();
  });

  it("keeps a mode picked before the server announced resizing", () => {
    const desk = new DesktopSession("s");
    desk.setScale("actual");
    desk.events.onmessage({ kind: "resizeSupported" });
    expect(desk.state).toMatchObject({ scale: "actual", canResize: true });
    desk.dispose();
  });

  it("view-only never resizes the remote desktop", async () => {
    const desk = new DesktopSession("s");
    desk.opened(info);
    desk.setViewOnly(true);
    desk.events.onmessage({ kind: "resizeSupported" });
    expect(desk.state).toMatchObject({ scale: "fit", canResize: true });
    desk.setScale("remote");
    desk.requestSize({ width: 1000, height: 700, scale: 125 });
    await settle();
    expect(calls("desktop_resize")).toEqual([]);
    desk.dispose();
  });

  it("turning view-only on leaves remote resize, and off returns to it unless a mode was picked", () => {
    const desk = new DesktopSession("s");
    desk.events.onmessage({ kind: "resizeSupported" });
    desk.setViewOnly(true);
    expect(desk.state.scale).toBe("fit");
    desk.setViewOnly(false);
    expect(desk.state.scale).toBe("remote");
    desk.dispose();
  });

  it("a default cursor event resets the cursor a custom one set", () => {
    const desk = new DesktopSession("s");
    desk.events.onmessage({ kind: "cursor", width: 0, height: 0, hotX: 0, hotY: 0, rgba: "" });
    expect(desk.state.cursor).toBe("none");
    desk.events.onmessage({ kind: "cursorDefault" });
    expect(desk.state.cursor).toBe("default");
    desk.dispose();
  });

  it("view-only sends no lock sync", async () => {
    const desk = new DesktopSession("s");
    desk.setViewOnly(true);
    desk.input([{ t: "locks", caps: true, num: true, scroll: false }]);
    await settle();
    expect(calls("desktop_input")).toEqual([]);
    desk.dispose();
  });

  it("view-only sends no input and no clipboard until turned off", async () => {
    vi.mocked(readClipboard).mockResolvedValue("secret");
    const desk = new DesktopSession("s");
    desk.setViewOnly(true);
    desk.input([key, { t: "pointer", x: 1, y: 2, buttons: 1 }, { t: "wheel", dx: 0, dy: 1 }]);
    await desk.syncClipboard();
    await settle();
    expect(calls("desktop_input")).toEqual([]);
    expect(calls("desktop_clipboard")).toEqual([]);
    expect(readClipboard).not.toHaveBeenCalled();

    desk.setViewOnly(false);
    desk.input([key]);
    await desk.syncClipboard();
    await settle();
    expect(calls("desktop_input")).toHaveLength(1);
    expect(calls("desktop_clipboard")).toHaveLength(1);
    desk.dispose();
  });

  it("starts view-only from the host setting", async () => {
    vi.mocked(prepareSshDial).mockResolvedValue([{ username: "", password: "" }, [], {}] as never);
    vi.mocked(withConnectPrompts).mockImplementation(((...args: unknown[]) => (args[4] as () => unknown)()) as never);
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_open" ? info : undefined)) as never);
    const conn = { id: "c", host: "h", port: 5900, vnc: { view_only: true } } as unknown as Connection;
    const id = await openDesktop(conn, { sessionId: "v" });
    expect(getDesktop(id)?.state.viewOnly).toBe(true);
    getDesktop(id)?.input([key]);
    await settle();
    expect(calls("desktop_input")).toEqual([]);
    await desktopClose(id);
  });

  it("opens an RDP host with its domain and reads view only from its own settings", async () => {
    vi.mocked(prepareSshDial).mockResolvedValue([{ username: "alice", password: "pw" }, [], {}] as never);
    vi.mocked(withConnectPrompts).mockImplementation(((...args: unknown[]) => (args[4] as () => unknown)()) as never);
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_open" ? info : undefined)) as never);
    const conn = { id: "c", host: "win", port: 3389, connection_type: "rdp", vnc: { view_only: false }, rdp: { domain: "CORP", view_only: true } } as unknown as Connection;
    const id = await openDesktop(conn, { sessionId: "r" });
    expect(getDesktop(id)?.state.viewOnly).toBe(true);
    expect(calls("desktop_open")[0][1]).toMatchObject({
      options: { protocol: "rdp", host: "win", port: 3389, username: "alice", password: "pw", domain: "CORP" },
    });
    expect((calls("desktop_open")[0][1] as { options: { gateway?: unknown } }).options.gateway).toBeUndefined();
    await desktopClose(id);
  });

  it("sends the RD Gateway with its own sign-in, or none for the host's", async () => {
    vi.mocked(prepareSshDial).mockResolvedValue([{ username: "alice", password: "pw" }, [], {}] as never);
    vi.mocked(withConnectPrompts).mockImplementation(((...args: unknown[]) => (args[4] as () => unknown)()) as never);
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_open" ? info : undefined)) as never);
    const conn = { id: "c", host: "pc.corp", port: 3389, connection_type: "rdp", rdp_gateway: { host: " gw.corp ", identity_id: "i1" } } as unknown as Connection;
    vi.mocked(resolveGatewayCredentials).mockResolvedValueOnce({ username: "CORP\\gw", password: "gwpw" });
    await desktopClose(await openDesktop(conn, { sessionId: "g1" }));
    vi.mocked(resolveGatewayCredentials).mockResolvedValueOnce(undefined);
    await desktopClose(await openDesktop({ ...conn, rdp_gateway: { host: "gw.corp" } }, { sessionId: "g2" }));
    const sent = calls("desktop_open").map(([, args]) => (args as { options: { gateway?: unknown } }).options.gateway);
    expect(sent).toEqual([
      { endpoint: "gw.corp", username: "CORP\\gw", password: "gwpw" },
      { endpoint: "gw.corp", username: undefined, password: undefined },
    ]);
  });
});

describe("unencrypted", () => {
  it("flags a direct connection without TLS only", () => {
    for (const security of ["none", "vnc_password", "ard"] as const) expect(unencrypted({ security, tunnelled: false })).toBe(true);
    for (const security of ["vencrypt_x509", "rdp_tls", "rdp_nla"] as const) expect(unencrypted({ security, tunnelled: false })).toBe(false);
    expect(unencrypted({ security: "none", tunnelled: true })).toBe(false);
  });
});

describe("a closed desktop session", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === command);
  const info: DesktopOpened = { width: 800, height: 600, name: "desk", security: "none", tunnelled: false };
  const conn = { id: "c", host: "h", port: 5900, connection_type: "vnc" } as unknown as Connection;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.mocked(prepareSshDial).mockResolvedValue([{ username: "", password: "" }, [], {}] as never);
    vi.mocked(withConnectPrompts).mockImplementation(((...args: unknown[]) => (args[4] as () => unknown)()) as never);
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_open" ? info : undefined)) as never);
  });

  it("hands a lost link to the reconnect loop instead of showing an error", async () => {
    const id = await openDesktop(conn, { sessionId: "d1" });
    getDesktop(id)!.events.onmessage({ kind: "closed", reason: "Connection reset", dropped: true });
    await vi.waitFor(() => expect(h.sessionClosed).toHaveBeenCalledWith("desktop", "d1", false));
    expect(h.markError).not.toHaveBeenCalled();
    expect(getDesktop(id)).toBeUndefined();
    await desktopClose(id);
  });

  it("marks a session the user disconnected as disconnected, whatever the server still reports", async () => {
    const id = await openDesktop(conn, { sessionId: "d1" });
    const { events } = getDesktop(id)!;
    vi.mocked(invoke).mockClear();
    disconnectDesktop(id);
    for (const dropped of [false, true]) events.onmessage({ kind: "closed", reason: "Connection reset", dropped });
    await settle();
    expect(calls("desktop_close")).toEqual([["desktop_close", { sessionId: "d1", reconnecting: false }]]);
    expect(h.markDisconnected).toHaveBeenCalledWith("d1");
    expect(h.markError).not.toHaveBeenCalled();
    expect(h.sessionClosed).not.toHaveBeenCalled();
  });

  it("shows the reason when the server ended the session", async () => {
    const id = await openDesktop(conn, { sessionId: "d2" });
    getDesktop(id)!.events.onmessage({ kind: "closed", reason: "logged off", dropped: false });
    await settle();
    expect(h.markError).toHaveBeenCalledWith("d2", "logged off");
    expect(h.sessionClosed).not.toHaveBeenCalled();
    await desktopClose(id);
  });

  it("a reconnect keeps the picked scale, view only and dismissed warning", async () => {
    const id = await openDesktop(conn, { sessionId: "d3" });
    const first = getDesktop(id)!;
    first.setScale("actual");
    first.setViewOnly(true);
    first.warningDismissed = true;
    first.events.onmessage({ kind: "closed", reason: null, dropped: true });
    await openDesktop(conn, { sessionId: id });
    const second = getDesktop(id)!;
    expect(second).not.toBe(first);
    expect(second.state).toMatchObject({ scale: "actual", viewOnly: true });
    expect(second.warningDismissed).toBe(true);
    second.events.onmessage({ kind: "resizeSupported" });
    expect(second.state.scale).toBe("actual");
    await desktopClose(id);
  });

  it("a remote-sized session waits for the new server to offer resizing again", async () => {
    const id = await openDesktop(conn, { sessionId: "d4" });
    getDesktop(id)!.events.onmessage({ kind: "resizeSupported" });
    expect(getDesktop(id)!.state.scale).toBe("remote");
    await desktopClose(id, true);
    await openDesktop(conn, { sessionId: id });
    expect(getDesktop(id)!.state.scale).toBe("fit");
    getDesktop(id)!.events.onmessage({ kind: "resizeSupported" });
    expect(getDesktop(id)!.state.scale).toBe("remote");
    await desktopClose(id);
  });

  it("closing the tab forgets what a reconnect would have kept", async () => {
    const id = await openDesktop(conn, { sessionId: "d5" });
    getDesktop(id)!.setScale("actual");
    await desktopClose(id, true);
    await desktopClose(id);
    await openDesktop(conn, { sessionId: id });
    expect(getDesktop(id)!.state.scale).toBe("fit");
    await desktopClose(id);
  });

  it("a tab hidden before the backend session opened is hidden once it has", async () => {
    const desk = new DesktopSession("d6");
    desk.setVisible(false);
    await settle();
    vi.mocked(invoke).mockClear();
    desk.opened(info);
    await settle();
    expect(calls("desktop_visible")).toEqual([["desktop_visible", { sessionId: "d6", visible: false }]]);
    desk.dispose();
  });
});

describe("DesktopSession file copy", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === command);
  const info: DesktopOpened = { width: 800, height: 600, name: "desk", security: "none", tunnelled: false };
  beforeEach(() => vi.mocked(invoke).mockClear());
  const list = (listId: number) => ({
    kind: "remoteFiles" as const,
    listId,
    files: [
      { index: 0, path: "a.txt", size: 5, isDir: false },
      { index: 1, path: "d/x", size: 6, isDir: false },
    ],
  });

  it("starts without file copy and learns it from the server", () => {
    const desk = new DesktopSession("s");
    expect(desk.state).toMatchObject({ fileCopy: false, remoteFiles: null });
    desk.events.onmessage({ kind: "fileCopySupported" });
    desk.events.onmessage(list(1));
    expect(desk.state.fileCopy).toBe(true);
    expect(desk.state.remoteFiles?.listId).toBe(1);
    desk.dispose();
  });

  it("fetching into the cache marks items ready with the written paths", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_fetch" ? [{ index: 0, path: "/cache/a.txt" }, { index: 1, path: "/cache/d/x" }] : undefined)) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    const written = await desk.fetchFiles([0, 1]);
    expect(written).toEqual([{ index: 0, path: "/cache/a.txt" }, { index: 1, path: "/cache/d/x" }]);
    expect(calls("desktop_files_fetch")[0][1]).toEqual({ sessionId: "s", transferId: "tid-1", listId: 1, indices: [0, 1], dest: null });
    expect(desk.state.fileItems).toMatchObject({ 0: { status: "ready", paths: ["/cache/a.txt"] }, 1: { status: "ready", paths: ["/cache/d"] } });
    desk.dispose();
  });

  it("zips a fetched folder of the given list through the backend, in a row that offers no retry", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_zip" ? "/stage/d.zip" : undefined)) as never);
    const desk = new DesktopSession("s");
    expect(await desk.zipFolder(3, 7)).toBe("/stage/d.zip");
    expect(calls("desktop_files_zip")[0][1]).toEqual({ sessionId: "s", transferId: "tid-1", listId: 3, index: 7 });
    expect(files.opts).toEqual({ once: true });
    desk.dispose();
  });

  it("zipping shows its progress and transfer on the folder row, and a cancel leaves the row idle", async () => {
    let stop!: (e: Error) => void;
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_zip") await new Promise<void>((_, reject) => (stop = reject));
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    const zipping = desk.zipFolder(1, 1);
    await settle();
    files.progress!({ transferred: 3, total: 6 });
    expect(desk.state.fileItems[1]).toMatchObject({ status: "zipping", transferId: "tid-1", transferred: 3, total: 6 });
    expect(desk.state.fileItems[0]).toBeUndefined();
    stop(new Error("Transfer cancelled"));
    await expect(zipping).rejects.toThrow("cancelled");
    expect(desk.state.fileItems[1]).toMatchObject({ status: "idle" });
    desk.dispose();
  });

  it("a failed zip keeps its error on the folder row and rejects", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_zip") throw new Error("Could not zip the folder: disk full");
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await expect(desk.zipFolder(1, 1)).rejects.toThrow("disk full");
    expect(desk.state.fileItems[1]).toMatchObject({ status: "error", error: expect.stringContaining("disk full") });
    desk.dispose();
  });

  it("a failed native drag turns the ready row into an error row so Fetch returns", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") return [{ index: 0, path: "/cache/a.txt" }];
      if (command === "desktop_drag_out") throw new Error("These files are no longer available to drag");
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await desk.fetchFiles([0]);
    await desk.dragOut(0, ["/cache/a.txt"]);
    expect(calls("desktop_drag_out")[0][1]).toEqual({ paths: ["/cache/a.txt"] });
    expect(desk.state.fileItems[0]).toMatchObject({ status: "error", error: expect.stringContaining("no longer available") });
    desk.dispose();
  });

  it("saving to a folder leaves the item's state as it was", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_fetch" ? [{ index: 0, path: "/dest/a.txt" }] : undefined)) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await desk.fetchFiles([0], "/dest");
    expect(desk.state.fileItems[0]).toMatchObject({ status: "idle" });
    expect(calls("desktop_files_fetch")[calls("desktop_files_fetch").length - 1][1]).toMatchObject({ dest: "/dest" });
    desk.dispose();
  });

  it("a failed fetch keeps the described error on the item and rejects", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") throw new Error("disk full");
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await expect(desk.fetchFiles([0])).rejects.toThrow("disk full");
    expect(desk.state.fileItems[0]).toMatchObject({ status: "error" });
    expect(desk.state.fileItems[0].error).toContain("disk full");
    desk.dispose();
  });

  it("a retry from the transfer panel settles the row it reruns", async () => {
    let fails = true;
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command !== "desktop_files_fetch") return undefined;
      if (fails) throw new Error("disk full");
      return [{ index: 1, path: "/cache/d/x" }];
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await expect(desk.fetchFiles([1])).rejects.toThrow("disk full");
    expect(desk.state.fileItems[1]).toMatchObject({ status: "error" });
    fails = false;
    await files.rerun!("tid-2", files.report);
    expect(desk.state.fileItems[1]).toMatchObject({ status: "ready", paths: ["/cache/d"] });
    desk.dispose();
  });

  it("a cancelled fetch, first run or retry, leaves the row idle", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") throw new Error("Transfer cancelled");
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await expect(desk.fetchFiles([0])).rejects.toThrow("cancelled");
    expect(desk.state.fileItems[0]).toMatchObject({ status: "idle" });
    await expect(files.rerun!("tid-2", files.report)).rejects.toThrow("cancelled");
    expect(desk.state.fileItems[0]).toMatchObject({ status: "idle" });
    desk.dispose();
  });

  it("progress shows on the fetching item", async () => {
    let finish!: () => void;
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") await new Promise<void>((r) => (finish = r));
      return [];
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    const pending = desk.fetchFiles([0]);
    await settle();
    expect(desk.state.fileItems[0]).toMatchObject({ status: "fetching" });
    files.progress!({ transferred: 2, total: 5 });
    expect(desk.state.fileItems[0]).toMatchObject({ status: "fetching", transferred: 2, total: 5 });
    finish();
    await pending;
    desk.dispose();
  });

  it("rows keep their own written path when two names differ only by a renumbering", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_fetch"
      ? [{ index: 0, path: "/cache/a (2).txt" }, { index: 1, path: "/cache/a.txt" }]
      : undefined)) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage({ kind: "remoteFiles", listId: 1, files: [{ index: 0, path: "a.txt", size: 1, isDir: false }, { index: 1, path: "a (2).txt", size: 1, isDir: false }] });
    await desk.fetchFiles([0, 1]);
    expect(desk.state.fileItems[0].paths).toEqual(["/cache/a (2).txt"]);
    expect(desk.state.fileItems[1].paths).toEqual(["/cache/a.txt"]);
    desk.dispose();
  });

  it("a folder without an entry of its own is fetched through all its files and resolves to its root", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_fetch"
      ? [{ index: 7, path: "/cache/d/a" }, { index: 8, path: "/cache/d/b" }]
      : undefined)) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage({ kind: "remoteFiles", listId: 1, files: [{ index: 7, path: "d/a", size: 1, isDir: false }, { index: 8, path: "d/b", size: 1, isDir: false }] });
    await desk.fetchFiles([7, 8]);
    expect(calls("desktop_files_fetch")[0][1]).toMatchObject({ indices: [7, 8] });
    expect(Object.keys(desk.state.fileItems)).toEqual(["7"]);
    expect(desk.state.fileItems[7].paths).toEqual(["/cache/d"]);
    desk.dispose();
  });

  it("a save that overlaps a running fetch leaves the rows ready with their paths", async () => {
    const finish: Record<string, () => void> = {};
    vi.mocked(invoke).mockImplementation((async (command: string, args: { dest: string | null }) => {
      if (command !== "desktop_files_fetch") return undefined;
      await new Promise<void>((r) => (finish[args.dest ?? "cache"] = r));
      return [{ index: 0, path: "/cache/a.txt" }, { index: 1, path: "/cache/d/x" }];
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    const auto = desk.fetchFiles([0, 1]);
    await settle();
    const save = desk.fetchFiles([0, 1], "/dest");
    await settle();
    finish.cache();
    await auto;
    expect(desk.state.fileItems[0]).toMatchObject({ status: "ready", paths: ["/cache/a.txt"] });
    finish["/dest"]();
    await save;
    expect(desk.state.fileItems[0]).toMatchObject({ status: "ready", paths: ["/cache/a.txt"] });
    expect(desk.state.fileItems[1]).toMatchObject({ status: "ready", paths: ["/cache/d"] });
    desk.dispose();
  });

  it("auto-fetches a small list once, even when the tray reopens after a cancel", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") throw new Error("Transfer cancelled");
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    desk.autoFetchOnce();
    await settle();
    expect(calls("desktop_files_fetch")).toHaveLength(1);
    expect(calls("desktop_files_fetch")[0][1]).toMatchObject({ indices: [0, 1] });
    expect(desk.state.fileItems[0]).toMatchObject({ status: "idle" });
    desk.autoFetchOnce();
    await settle();
    expect(calls("desktop_files_fetch")).toHaveLength(1);
    desk.events.onmessage(list(2));
    desk.autoFetchOnce();
    await settle();
    expect(calls("desktop_files_fetch")).toHaveLength(2);
    desk.dispose();
  });

  it("a view-only session auto-fetches nothing until view-only is turned off", async () => {
    vi.mocked(invoke).mockResolvedValue([] as never);
    const desk = new DesktopSession("s");
    desk.setViewOnly(true);
    desk.events.onmessage(list(1));
    desk.autoFetchOnce();
    await settle();
    expect(calls("desktop_files_fetch")).toHaveLength(0);
    desk.setViewOnly(false);
    desk.autoFetchOnce();
    await settle();
    expect(calls("desktop_files_fetch")).toHaveLength(1);
    desk.dispose();
  });

  it("auto-fetch skips rows already fetched and a list too large", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_fetch" ? [{ index: 0, path: "/cache/a.txt" }] : undefined)) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await desk.fetchFiles([0]);
    desk.autoFetchOnce();
    await settle();
    const indices = () => calls("desktop_files_fetch").map(([, args]) => (args as { indices: number[] }).indices);
    expect(indices()).toEqual([[0], [1]]);
    desk.events.onmessage({ kind: "remoteFiles", listId: 2, files: [{ index: 0, path: "huge.bin", size: AUTO_FETCH_MAX_BYTES + 1, isDir: false }] });
    desk.autoFetchOnce();
    await settle();
    expect(indices()).toHaveLength(2);
    desk.dispose();
  });

  it("fetching no indices starts no transfer", async () => {
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    expect(await desk.fetchFiles([])).toEqual([]);
    expect(calls("desktop_files_fetch")).toHaveLength(0);
    desk.dispose();
  });

  it("saving an error row to a folder keeps its error text", async () => {
    let fails = true;
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command !== "desktop_files_fetch") return undefined;
      if (fails) throw new Error("disk full");
      return [{ index: 0, path: "/dest/a.txt" }];
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await expect(desk.fetchFiles([0])).rejects.toThrow("disk full");
    fails = false;
    await desk.fetchFiles([0], "/dest");
    expect(desk.state.fileItems[0]).toMatchObject({ status: "error", error: expect.stringContaining("disk full") });
    desk.dispose();
  });

  it("a link lost during a fetch leaves the translated reason on the row", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") throw new BackendError("connection-lost", "Connection lost");
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await expect(desk.fetchFiles([0])).rejects.toThrow("Connection lost");
    expect(desk.state.fileItems[0]).toMatchObject({ status: "error", error: "errors.connection-lost" });
    desk.dispose();
  });

  it("progress from a fetch that lost its row to a newer one never shows on it", async () => {
    const finish: (() => void)[] = [];
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") await new Promise<void>((r) => finish.push(r));
      return [];
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    const first = desk.fetchFiles([0]);
    const second = desk.fetchFiles([0]);
    await settle();
    const [earlier, later] = vi.mocked(onTransferProgress).mock.calls.slice(-2).map(([, cb]) => cb);
    earlier({ transferred: 4, total: 5 });
    later({ transferred: 1, total: 5 });
    earlier({ transferred: 5, total: 5 });
    expect(desk.state.fileItems[0]).toMatchObject({ status: "fetching", transferred: 1, total: 5 });
    finish.forEach((done) => done());
    await Promise.all([first, second]);
    desk.dispose();
  });

  it("a new list during a fetch drops the fetch's late progress and result", async () => {
    let finish!: () => void;
    vi.mocked(invoke).mockImplementation((async (command: string) => {
      if (command === "desktop_files_fetch") await new Promise<void>((r) => (finish = r));
      return [{ index: 0, path: "/cache/a.txt" }];
    }) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    const pending = desk.fetchFiles([0]);
    await settle();
    desk.events.onmessage(list(2));
    files.progress!({ transferred: 1, total: 5 });
    finish();
    await pending;
    expect(desk.state.fileItems).toEqual({});
    desk.dispose();
  });

  it("a new list id clears item state, the same list id keeps it", async () => {
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_fetch" ? [{ index: 0, path: "/cache/a.txt" }] : undefined)) as never);
    const desk = new DesktopSession("s");
    desk.events.onmessage(list(1));
    await desk.fetchFiles([0]);
    desk.events.onmessage(list(1));
    expect(desk.state.fileItems[0]?.status).toBe("ready");
    desk.events.onmessage(list(2));
    expect(desk.state.fileItems).toEqual({});
    desk.dispose();
  });

  it("a reconnect starts with no copied files, even though the session id is kept", async () => {
    vi.mocked(prepareSshDial).mockResolvedValue([{ username: "", password: "" }, [], {}] as never);
    vi.mocked(withConnectPrompts).mockImplementation(((...args: unknown[]) => (args[4] as () => unknown)()) as never);
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_open" ? info : undefined)) as never);
    const conn = { id: "c", host: "win", port: 3389, connection_type: "rdp" } as unknown as Connection;
    const id = await openDesktop(conn, { sessionId: "fc" });
    const first = getDesktop(id)!;
    first.events.onmessage({ kind: "fileCopySupported" });
    first.events.onmessage(list(1));
    first.events.onmessage({ kind: "closed", reason: null, dropped: true });
    await openDesktop(conn, { sessionId: id });
    expect(getDesktop(id)!.state).toMatchObject({ protocol: "rdp", fileCopy: false, remoteFiles: null, fileItems: {} });
    await desktopClose(id);
  });
});

describe("DesktopSession offerFiles", () => {
  const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === command);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockResolvedValue(undefined as never);
  });

  it("runs detached from the queue slots and sends the paste point", async () => {
    const desk = new DesktopSession("s");
    await desk.offerFiles(["/a/report.pdf"], { x: 4, y: 5 });
    expect(files.opts).toEqual({ detached: true });
    expect(calls("desktop_files_offer")[0][1]).toEqual({ sessionId: "s", transferId: "tid-1", paths: ["/a/report.pdf"], pasteAt: [4, 5] });
  });

  it("a focus sync with text copied before the offer keeps the files on the remote clipboard", async () => {
    vi.mocked(readClipboard).mockResolvedValue("copied before");
    const desk = new DesktopSession("s");
    await desk.offerFiles(["/a/report.pdf"]);
    await desk.syncClipboard();
    expect(calls("desktop_clipboard")).toHaveLength(0);
    vi.mocked(readClipboard).mockResolvedValue("copied after");
    await desk.syncClipboard();
    await vi.waitFor(() => expect(calls("desktop_clipboard")).toHaveLength(1));
  });

  it("warns how many entries the offer's queue row left out", async () => {
    files.transfers = [{ id: "tid-1", skipped: ["/a/project/x", "/a/project/y"] }];
    await new DesktopSession("s").offerFiles(["/a/project"]);
    files.transfers = [];
    expect(appToast).toHaveBeenCalledWith("warning", "desktop.files.pastedLeftOut");
    expect(appToast).not.toHaveBeenCalledWith("success", expect.anything());
  });

  it("Send files says to paste on the remote; a drop pastes by itself and says nothing first", async () => {
    const desk = new DesktopSession("s");
    await desk.offerFiles(["/a/report.pdf"]);
    expect(appToast).toHaveBeenCalledWith("info", "desktop.files.readyToPaste", { duration: 8000 });
    vi.mocked(appToast).mockClear();
    await desk.offerFiles(["/a/report.pdf"], { x: 4, y: 5 });
    expect(appToast).not.toHaveBeenCalledWith("info", expect.anything(), expect.anything());
  });

  it("confirms a complete offer with a success toast", async () => {
    const desk = new DesktopSession("s");
    await desk.offerFiles(["/a/report.pdf"]);
    expect(appToast).toHaveBeenCalledWith("success", "desktop.files.pasted");
  });

  it("a retry offers again without clicking at the old drop point", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("refused"));
    const desk = new DesktopSession("s");
    await desk.offerFiles(["/a/report.pdf"], { x: 4, y: 5 });
    await files.rerun!("tid-2", files.report);
    expect(calls("desktop_files_offer").map(([, args]) => (args as { pasteAt: unknown }).pasteAt)).toEqual([[4, 5], null]);
  });

  it("a phone send copies the files inside its row, then offers them, and clears the copies once the offer ends", async () => {
    let end!: () => void;
    vi.mocked(invoke).mockImplementation((async (command: string) => (command === "desktop_files_offer"
      ? new Promise<void>((resolve) => { end = resolve; })
      : undefined)) as never);
    files.stageContentFiles.mockImplementation(async (_files: unknown, _tid: string, report: Report) => {
      report({ transferred: 5, total: 5 });
      return ["/cache/voltius-uploads/tid-1/0/a.pdf"];
    });
    const picked = [{ uri: "webview-file:1", name: "a.pdf", size: 5 }];
    const desk = new DesktopSession("s");
    const sent = desk.sendContent(picked, { x: 4, y: 5 });
    await vi.waitFor(() => expect(calls("desktop_files_offer")).toHaveLength(1));
    expect(files.stageContentFiles).toHaveBeenCalledExactlyOnceWith(picked, "tid-1", files.report);
    expect(files.report.mock.calls.map(([p]) => p)).toEqual([{ transferred: 5, total: 5 }, { transferred: 0, total: 0 }]);
    expect(calls("desktop_files_offer")[0][1]).toEqual({ sessionId: "s", transferId: "tid-1", paths: ["/cache/voltius-uploads/tid-1/0/a.pdf"], pasteAt: [4, 5] });
    expect(files.clearStaged).not.toHaveBeenCalled();
    end();
    await sent;
    expect(files.clearStaged).toHaveBeenCalledExactlyOnceWith("tid-1");
    expect(appToast).toHaveBeenCalledWith("success", "desktop.files.pasted");
  });

  it("a phone send runs as a row that offers no retry: its copies are gone after the first run", async () => {
    files.stageContentFiles.mockResolvedValue(["/cache/voltius-uploads/tid-1/0/a.pdf"]);
    await new DesktopSession("s").sendContent([{ uri: "content://a/1", name: "a.pdf", size: 5 }]);
    expect(files.opts).toEqual({ detached: true, once: true });
  });

  it("a failed copy offers nothing and still clears what was copied", async () => {
    files.stageContentFiles.mockRejectedValue(new Error("No space left on device"));
    await new DesktopSession("s").sendContent([{ uri: "content://a/1", name: "a.pdf", size: 5 }]);
    expect(calls("desktop_files_offer")).toHaveLength(0);
    expect(files.clearStaged).toHaveBeenCalledExactlyOnceWith("tid-1");
  });

  it("a failed offer still clears the copies", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("The clipboard changed"));
    files.stageContentFiles.mockResolvedValue(["/cache/voltius-uploads/tid-1/0/a.pdf"]);
    await new DesktopSession("s").sendContent([{ uri: "content://a/1", name: "a.pdf", size: 5 }]);
    expect(files.clearStaged).toHaveBeenCalledExactlyOnceWith("tid-1");
  });

  it("sending nothing makes no row", async () => {
    files.opts = null;
    await new DesktopSession("s").sendContent([]);
    expect(files.opts).toBeNull();
    expect(files.stageContentFiles).not.toHaveBeenCalled();
  });

  it("a second offer starts at once and leaves replacing the first to the session", async () => {
    vi.mocked(invoke).mockImplementation((async () => new Promise(() => {})) as never);
    const desk = new DesktopSession("s");
    void desk.offerFiles(["C:\\r\\report.pdf"]);
    await vi.waitFor(() => expect(calls("desktop_files_offer")).toHaveLength(1));
    void desk.offerFiles(["C:\\r\\report.pdf"]);
    await vi.waitFor(() => expect(calls("desktop_files_offer")).toHaveLength(2));
    expect(files.cancel).not.toHaveBeenCalled();
  });
});
