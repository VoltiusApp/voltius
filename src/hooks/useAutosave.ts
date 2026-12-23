import { useCallback, useEffect, useRef, useState } from "react";
import { logFailure } from "@/lib/logger";

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

const DEFAULT_DELAY = 600;
const SAVED_DISPLAY_MS = 2000;

export function useAutosave({
  onSave,
  canSave,
  readOnly = false,
  delay = DEFAULT_DELAY,
  flushOnUnmount = false,
}: {
  onSave: () => void | Promise<void>;
  canSave?: () => boolean;
  readOnly?: boolean;
  delay?: number;
  /** Save a pending edit when the form unmounts. The mobile edit screens can be popped
   *  by the system Back without going through the form's close, which would otherwise
   *  drop the last debounce window of typing. */
  flushOnUnmount?: boolean;
}) {
  const [saveState, setSaveState] = useState<SaveState>("idle");
  // The user changed something autosave cannot persist yet (canSave() is false), so
  // leaving now would lose it. Mobile edit screens confirm a discard while it is set.
  const [blocked, setBlocked] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const canSaveRef = useRef(canSave);
  canSaveRef.current = readOnly ? () => false : canSave;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const pendingRef = useRef(false);

  const markDirty = useCallback(() => { dirtyRef.current = true; }, []);

  // Every result drops the timer of an earlier "saved", which would blank it.
  const showState = useCallback((state: SaveState) => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    setSaveState(state);
  }, []);

  const markSaved = useCallback(() => {
    showState("saved");
    savedTimerRef.current = setTimeout(() => setSaveState("idle"), SAVED_DISPLAY_MS);
  }, [showState]);

  const markFailed = useCallback((e: unknown) => {
    logFailure("autosave")(e);
    showState("error");
  }, [showState]);

  const runSave = useCallback(() => {
    pendingRef.current = false;
    showState("saving");
    const result = onSaveRef.current();
    if (result instanceof Promise) result.then(markSaved, markFailed);
    else markSaved();
  }, [showState, markSaved, markFailed]);

  const schedule = useCallback((): (() => void) | undefined => {
    if (!dirtyRef.current) return undefined;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const savable = !canSaveRef.current || canSaveRef.current();
    pendingRef.current = savable;
    setBlocked(!savable && !readOnlyRef.current);
    if (!savable) return undefined;
    setSaveState("dirty");
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      runSave();
    }, delay);
    return () => {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
  }, [delay, runSave]);

  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      if (!canSaveRef.current || canSaveRef.current()) runSave();
    }
  }, [runSave]);

  // The schedule effect's own cleanup clears the timer on unmount, so this goes by
  // pendingRef (scheduled and not yet saved) rather than by the timer.
  useEffect(() => {
    if (!flushOnUnmount) return undefined;
    return () => {
      if (pendingRef.current && (!canSaveRef.current || canSaveRef.current())) runSave();
    };
  }, [flushOnUnmount, runSave]);

  const flushAndClose = useCallback((onClose: () => void) => {
    flush();
    onClose();
  }, [flush]);

  return { schedule, markDirty, flushAndClose, flush, saveState, blocked };
}
