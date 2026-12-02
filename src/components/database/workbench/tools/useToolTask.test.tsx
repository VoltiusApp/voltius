import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ cancel: vi.fn() }));
vi.mock("@/lib/database/client", () => ({
  query: vi.fn(),
  transaction: vi.fn(),
  cancel: h.cancel,
}));

import { enqueue } from "@/lib/database/sessionQueue";
import { track } from "../sessionActions";
import { useToolTask } from "./useToolTask";

function gate() {
  let open = () => {};
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

beforeEach(() => {
  h.cancel.mockReset().mockResolvedValue(undefined);
});

describe("useToolTask", () => {
  it("cancelling while the task waits behind another tab only skips it", async () => {
    const { result } = renderHook(() => useToolTask<string>(["s1"]));
    const otherTab = gate();
    const queued = enqueue("s1", () => otherTab.promise);
    const body = vi.fn(async () => "done");
    let outcome: Promise<string | null> = Promise.resolve(null);
    act(() => {
      outcome = result.current.run(({ signal }) => track({ id: "s1" }, "read", body, undefined, { signal }));
    });
    act(() => result.current.cancel());
    expect(h.cancel).not.toHaveBeenCalled();
    otherTab.open();
    await queued;
    await act(async () => void (await outcome));
    expect(body).not.toHaveBeenCalled();
    expect(result.current.status).toBe("cancelled");
  });

  it("cancelling while its own statement runs interrupts that statement", async () => {
    const { result } = renderHook(() => useToolTask<string>(["s1"]));
    const statement = gate();
    const started = gate();
    let outcome: Promise<string | null> = Promise.resolve(null);
    act(() => {
      outcome = result.current.run(({ signal }) =>
        track({ id: "s1" }, "read", async () => {
          started.open();
          await statement.promise;
          return "done";
        }, undefined, { signal }),
      );
    });
    await started.promise;
    act(() => result.current.cancel());
    await waitFor(() => expect(h.cancel).toHaveBeenCalledWith("s1"));
    statement.open();
    await act(async () => void (await outcome));
    expect(result.current.status).toBe("cancelled");
  });

  it("closing the tool interrupts only the statement of its own running task", async () => {
    const { result, unmount } = renderHook(() => useToolTask<string>(["s1", "s2"]));
    const statement = gate();
    const started = gate();
    act(() => {
      void result.current.run(({ signal }) =>
        track({ id: "s1" }, "read", async () => {
          started.open();
          await statement.promise;
          return "done";
        }, undefined, { signal }),
      );
    });
    await started.promise;
    unmount();
    await waitFor(() => expect(h.cancel).toHaveBeenCalledTimes(1));
    expect(h.cancel).toHaveBeenCalledWith("s1");
    statement.open();
  });
});
