import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { useAutosave, type SaveState } from "./useAutosave";

vi.mock("@/lib/logger", () => ({ logFailure: () => () => {} }));

afterEach(() => { cleanup(); vi.useRealTimers(); });

let setValue: (v: string) => void = () => {};
let lastBlocked = false;
let lastSaveState: SaveState = "idle";

function Harness({ onSave, flushOnUnmount }: { onSave: (v: string) => void | Promise<void>; flushOnUnmount?: boolean }) {
  const [value, set] = useState("start");
  const { schedule, markDirty, blocked, saveState } = useAutosave({
    onSave: () => onSave(value),
    canSave: () => value.trim().length > 0,
    flushOnUnmount,
  });
  setValue = (v) => { markDirty(); set(v); };
  lastBlocked = blocked;
  lastSaveState = saveState;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => schedule(), [value]);
  return null;
}

describe("useAutosave", () => {
  test("blocked while an edit can't be saved, cleared once it can", () => {
    vi.useFakeTimers();
    render(<Harness onSave={() => {}} />);
    expect(lastBlocked).toBe(false);
    act(() => setValue(""));
    expect(lastBlocked).toBe(true);
    act(() => setValue("ok"));
    expect(lastBlocked).toBe(false);
  });

  test("flushOnUnmount saves the edit still waiting on the debounce", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const { unmount } = render(<Harness onSave={onSave} flushOnUnmount />);
    act(() => setValue("typed"));
    unmount();
    expect(onSave).toHaveBeenCalledWith("typed");
  });

  test("without it an unmount drops the pending edit (desktop closes through flushAndClose)", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const { unmount } = render(<Harness onSave={onSave} />);
    act(() => setValue("typed"));
    unmount();
    expect(onSave).not.toHaveBeenCalled();
  });

  test("flushOnUnmount never saves an edit that can't be saved, nor twice", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const { unmount } = render(<Harness onSave={onSave} flushOnUnmount />);
    act(() => setValue("saved"));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onSave).toHaveBeenCalledTimes(1);
    act(() => setValue(""));
    unmount();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  test("a rejected save reads as failed until the next save goes through", async () => {
    vi.useFakeTimers();
    const onSave = vi.fn<(v: string) => Promise<void>>().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue();
    render(<Harness onSave={onSave} />);
    act(() => setValue("first"));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(lastSaveState).toBe("error");

    act(() => setValue("second"));
    expect(lastSaveState).toBe("dirty");
    await act(() => vi.advanceTimersByTimeAsync(700));
    expect(lastSaveState).toBe("saved");
  });

  test("an earlier save that finishes late does not blank a failure", async () => {
    vi.useFakeTimers();
    const after = (ms: number, settle: () => void) => setTimeout(settle, ms);
    const onSave = vi.fn<(v: string) => Promise<void>>()
      .mockImplementationOnce(() => new Promise((resolve) => after(1000, resolve)))
      .mockImplementationOnce(() => new Promise((_, reject) => after(1000, () => reject(new Error("disk full")))));
    render(<Harness onSave={onSave} />);
    act(() => setValue("first"));
    await act(() => vi.advanceTimersByTimeAsync(700));
    act(() => setValue("second"));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(lastSaveState).toBe("error");
  });
});
