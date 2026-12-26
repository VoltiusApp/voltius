// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type CloseHandler = (event: { preventDefault: () => void }) => unknown;

const w = vi.hoisted(() => ({
  handlers: [] as CloseHandler[],
  invoke: vi.fn(() => Promise.resolve()),
  failNext: false,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    hide: () => Promise.resolve(),
    isVisible: () => Promise.resolve(false),
    onCloseRequested: (cb: CloseHandler) => {
      if (w.failNext) {
        w.failNext = false;
        return Promise.reject(new Error("no window"));
      }
      w.handlers.push(cb);
      return Promise.resolve(() => { w.handlers = w.handlers.filter((h) => h !== cb); });
    },
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: w.invoke }));

import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";
import { addQuitHold, addQuitHook } from "./appQuit";
import { holdQuitWhileTransactionsOpen } from "./closeSession";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function fireClose(): Promise<void> {
  await flush();
  const prevent = vi.fn();
  await w.handlers[w.handlers.length - 1]({ preventDefault: prevent });
  expect(prevent).toHaveBeenCalled();
}

const withTransaction = (open: boolean): void =>
  useDatabaseStore.setState({ sessions: { a: { transactions: open ? { "": 1 } : {}, databases: null, tabs: [] } as unknown as DbSessionState } });

const cleanups: (() => void)[] = [];
const track = (off: () => void): (() => void) => {
  cleanups.push(off);
  return off;
};

beforeEach(() => {
  w.invoke.mockClear();
  withTransaction(false);
  useTransactionCloseStore.setState({ pending: null, quit: false });
});

afterEach(async () => {
  cleanups.splice(0).forEach((off) => off());
  await flush();
});

describe("the window close listener", () => {
  test("is absent while no transaction is open and no plugin hook is registered", async () => {
    track(holdQuitWhileTransactionsOpen());
    await flush();
    expect(w.handlers).toHaveLength(0);
  });

  test("is registered while a transaction is open, and removed when it ends", async () => {
    track(holdQuitWhileTransactionsOpen());
    withTransaction(true);
    await flush();
    expect(w.handlers).toHaveLength(1);
    withTransaction(false);
    await flush();
    expect(w.handlers).toHaveLength(0);
  });

  test("holds the quit and asks while a transaction is open", async () => {
    track(holdQuitWhileTransactionsOpen());
    withTransaction(true);
    await fireClose();
    expect(w.invoke).not.toHaveBeenCalled();
    expect(useTransactionCloseStore.getState()).toMatchObject({ pending: ["a"], quit: true });
  });

  test("a plugin hook registers it, and the hook runs before the quit", async () => {
    const hook = vi.fn();
    track(addQuitHook(hook));
    await fireClose();
    expect(hook).toHaveBeenCalled();
    expect(w.invoke).toHaveBeenCalledWith("force_quit");
  });

  test("one listener serves hooks and holds", async () => {
    track(addQuitHook(() => {}));
    track(addQuitHold(() => false));
    await flush();
    expect(w.handlers).toHaveLength(1);
  });

  test("a throwing hold does not block the quit", async () => {
    track(addQuitHold(() => { throw new Error("boom"); }));
    await fireClose();
    expect(w.invoke).toHaveBeenCalledWith("force_quit");
  });

  test("a reloaded page answers the close the previous page listened for", async () => {
    sessionStorage.clear();
    vi.resetModules();
    const fresh = await import("./appQuit");
    fresh.answerCloseAfterReload();
    await flush();
    expect(w.handlers).toHaveLength(0);

    track(addQuitHook(() => {}));
    await flush();
    w.handlers = [];

    vi.resetModules();
    const reloaded = await import("./appQuit");
    reloaded.answerCloseAfterReload();
    await vi.waitFor(() => expect(w.handlers).toHaveLength(1));
    await fireClose();
    expect(w.invoke).toHaveBeenCalledWith("force_quit");
    w.handlers = [];
  });

  test("a failed registration is retried on the next registration", async () => {
    w.failNext = true;
    const off = addQuitHold(() => false);
    await flush();
    expect(w.handlers).toHaveLength(0);
    off();
    track(addQuitHold(() => false));
    await flush();
    expect(w.handlers).toHaveLength(1);
  });
});
