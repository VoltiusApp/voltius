// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";

type CloseHandler = (event: { preventDefault: () => void }) => unknown;

const { closeHandlers, invoke } = vi.hoisted(() => ({
  closeHandlers: [] as CloseHandler[],
  invoke: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    hide: () => Promise.resolve(),
    isVisible: () => Promise.resolve(false),
    onCloseRequested: (cb: CloseHandler) => {
      closeHandlers.push(cb);
      return Promise.resolve(() => {});
    },
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { addQuitHold, addQuitHook } from "./appQuit";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function fireClose(): Promise<void> {
  await flush();
  const prevent = vi.fn();
  await closeHandlers[closeHandlers.length - 1]({ preventDefault: prevent });
  expect(prevent).toHaveBeenCalled();
}

beforeEach(() => invoke.mockClear());

describe("the close handler with quit holds", () => {
  test("a hold keeps the app open and skips the quit hooks", async () => {
    const hook = vi.fn();
    const offHook = addQuitHook(hook);
    const offHold = addQuitHold(() => true);
    await fireClose();
    expect(hook).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    offHold();
    offHook();
  });

  test("every hold is asked, and a released one lets the quit through", async () => {
    const first = vi.fn(() => false);
    const second = vi.fn(() => false);
    const offFirst = addQuitHold(first);
    const offSecond = addQuitHold(second);
    await fireClose();
    expect(first).toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("force_quit");
    offFirst();
    offSecond();
  });

  test("registers a single close listener for hooks and holds", async () => {
    addQuitHook(() => {})();
    addQuitHold(() => false)();
    await flush();
    expect(closeHandlers).toHaveLength(1);
  });
});
