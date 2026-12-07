// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ serialize: vi.fn((_options: unknown) => "state"), order: [] as string[] }));
vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    serialize(options: unknown) {
      h.order.push("serialize");
      return h.serialize(options);
    }
  },
}));

import { serializeTerminal, SNAPSHOT_SCROLLBACK_LINES, __setTerminalCacheForTest } from "./useTerminal";

function fakeTerminal() {
  return {
    loadAddon: vi.fn(),
    write: vi.fn((_data: string, done: () => void) => {
      setTimeout(() => {
        h.order.push("drained");
        done();
      }, 0);
    }),
  };
}

beforeEach(() => {
  h.serialize.mockClear();
  h.order.length = 0;
  __setTerminalCacheForTest(new Map());
});

test("the snapshot carries a bounded scrollback, serialized once the parser has drained", async () => {
  const terminal = fakeTerminal();
  __setTerminalCacheForTest(new Map([["s1", { terminal }]]) as never);

  expect(await serializeTerminal("s1")).toBe("state");
  expect(h.serialize).toHaveBeenCalledWith({ scrollback: SNAPSHOT_SCROLLBACK_LINES });
  expect(h.order).toEqual(["drained", "serialize"]);
});

test("the addon is loaded into a terminal once", async () => {
  const terminal = fakeTerminal();
  __setTerminalCacheForTest(new Map([["s1", { terminal }]]) as never);

  await serializeTerminal("s1");
  await serializeTerminal("s1");

  expect(terminal.loadAddon).toHaveBeenCalledOnce();
});

test("no cached terminal means no snapshot", async () => {
  expect(await serializeTerminal("missing")).toBeNull();
});
