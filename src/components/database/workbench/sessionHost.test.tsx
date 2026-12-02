// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import "@/i18n";
import { enqueue } from "@/lib/database/sessionQueue";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { useSessionLifecycle } from "./sessionHost";

const h = vi.hoisted(() => ({ disconnect: vi.fn(async (_session: { id: string }) => undefined) }));
vi.mock("@/lib/database/client", () => ({ disconnect: h.disconnect, query: vi.fn() }));
vi.mock("@/stores/databaseCatalogStore", () => ({ dropCatalog: vi.fn() }));

const session = (id: string) => ({
  id, name: id, engine: "postgresql" as const, writable: true, database: "shop", serverVersion: "16",
});

beforeEach(() => {
  h.disconnect.mockClear();
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "", paletteOpen: false });
});

test("attach adds sessions; close disconnects and removes them", async () => {
  const { result } = renderHook(() => useSessionLifecycle());
  act(() => result.current.attach(session("a"), { environment: "staging" }));
  expect(useDatabaseWorkbench.getState().sessions[0]).toMatchObject({ id: "a", environment: "staging" });
  expect(useDatabaseWorkbench.getState().activeSessionId).toBe("a");
  await act(() => result.current.close("a"));
  expect(useDatabaseWorkbench.getState().sessions).toEqual([]);
  expect(h.disconnect).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
});

test("unmounting disconnects every live session and late opens are closed again", () => {
  const { result, unmount } = renderHook(() => useSessionLifecycle());
  act(() => {
    result.current.attach(session("a"), {});
    result.current.attach(session("b"), {});
  });
  unmount();
  expect(useDatabaseWorkbench.getState().sessions).toEqual([]);
  expect(h.disconnect.mock.calls.map(([s]) => s.id)).toEqual(["a", "b"]);
  result.current.attach(session("late"), {});
  expect(useDatabaseWorkbench.getState().sessions).toEqual([]);
  expect(h.disconnect).toHaveBeenLastCalledWith(expect.objectContaining({ id: "late" }));
});

test("queue activity drives the session status", async () => {
  const { result } = renderHook(() => useSessionLifecycle());
  act(() => result.current.attach(session("a"), {}));
  let release = () => undefined as void;
  const running = enqueue("a", () => new Promise<void>((resolve) => (release = resolve)));
  expect(useDatabaseWorkbench.getState().sessions[0].status).toBe("busy");
  await act(async () => {
    await Promise.resolve(); // the queued task starts on the next microtask
    release();
    await running;
  });
  expect(useDatabaseWorkbench.getState().sessions[0].status).toBe("connected");
});
