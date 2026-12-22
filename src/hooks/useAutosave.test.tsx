import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { useAutosave } from "./useAutosave";

afterEach(() => { cleanup(); vi.useRealTimers(); });

let setValue: (v: string) => void = () => {};
let lastBlocked = false;
let lastSaveState = "";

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

  test("a save that fails shows as unsaved, never saved", async () => {
    vi.useFakeTimers();
    render(<Harness onSave={() => Promise.reject(new Error("disk full"))} />);
    act(() => setValue("typed"));
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(lastSaveState).toBe("dirty");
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
});
