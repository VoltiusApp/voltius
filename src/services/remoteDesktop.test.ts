import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn(), Channel: class { onmessage = () => {}; } }));
vi.mock("@/services/sftpTarget", () => ({ prepareSshDial: vi.fn() }));
vi.mock("@/services/authPrompt", () => ({ withConnectPrompts: vi.fn() }));
vi.mock("@/utils/clipboard", () => ({ readClipboard: vi.fn(), writeClipboard: vi.fn() }));
vi.mock("@/stores/sessionStore", () => ({ useSessionStore: { getState: () => ({ markError: vi.fn() }) } }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));

import { frameBytes, parseFrame } from "./remoteDesktop";

interface TestRect { x: number; y: number; w: number; h: number; fill?: number }

function encode(rects: TestRect[], { tag = 0, count = rects.length } = {}): Uint8Array<ArrayBuffer> {
  const size = 3 + rects.reduce((n, r) => n + 8 + r.w * r.h * 4, 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, tag);
  view.setUint16(1, count, true);
  let at = 3;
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
    const rects = parseFrame(encode([{ x: 1, y: 2, w: 3, h: 4, fill: 7 }, { x: 300, y: 65535, w: 1, h: 1, fill: 9 }]));
    expect(rects.map(({ x, y, w, h }) => ({ x, y, w, h }))).toEqual([
      { x: 1, y: 2, w: 3, h: 4 },
      { x: 300, y: 65535, w: 1, h: 1 },
    ]);
    expect(rects[0].data.length).toBe(3 * 4 * 4);
    expect([...new Set(rects[0].data)]).toEqual([7]);
    expect([...rects[1].data]).toEqual([9, 9, 9, 9]);
  });

  it("reads little-endian header fields", () => {
    const bytes = encode([{ x: 0x0102, y: 0x0304, w: 1, h: 1 }]);
    expect([...bytes.subarray(1, 7)]).toEqual([1, 0, 0x02, 0x01, 0x04, 0x03]);
    expect(parseFrame(bytes)[0]).toMatchObject({ x: 0x0102, y: 0x0304 });
  });

  it("ignores a message with another tag", () => {
    expect(parseFrame(encode([{ x: 0, y: 0, w: 1, h: 1 }], { tag: 1 }))).toEqual([]);
  });

  it("stops at a truncated rect and keeps the complete ones", () => {
    const whole = encode([{ x: 0, y: 0, w: 1, h: 1 }, { x: 5, y: 5, w: 2, h: 2 }]);
    const rects = parseFrame(whole.slice(0, whole.length - 1));
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({ x: 0, y: 0 });
  });

  it("stops when the count promises more rects than the message holds", () => {
    expect(parseFrame(encode([{ x: 0, y: 0, w: 1, h: 1 }], { count: 3 }))).toHaveLength(1);
  });

  it("skips empty rects without losing the next one", () => {
    const rects = parseFrame(encode([{ x: 0, y: 0, w: 0, h: 5 }, { x: 4, y: 4, w: 1, h: 1 }]));
    expect(rects.map((r) => r.x)).toEqual([4]);
  });

  it("parses a view into a larger buffer", () => {
    const frame = encode([{ x: 7, y: 8, w: 1, h: 1, fill: 3 }]);
    const padded = new Uint8Array(frame.length + 10);
    padded.set(frame, 5);
    const rects = parseFrame(padded.subarray(5, 5 + frame.length));
    expect(rects[0]).toMatchObject({ x: 7, y: 8 });
    expect([...rects[0].data]).toEqual([3, 3, 3, 3]);
  });

  it("returns nothing for a message shorter than its header", () => {
    expect(parseFrame(new Uint8Array([0, 1]))).toEqual([]);
  });
});

describe("frameBytes", () => {
  it("accepts the raw channel body as an ArrayBuffer or a byte array", () => {
    expect([...frameBytes(new Uint8Array([0, 1, 2]).buffer)!]).toEqual([0, 1, 2]);
    expect([...frameBytes([0, 1, 2])!]).toEqual([0, 1, 2]);
    expect(frameBytes({ kind: "bell" })).toBeNull();
  });
});
