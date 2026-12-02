// Undo/redo over the controlled PendingChanges. History is dropped whenever the
// parent replaces the changes itself (apply, discard, reload).
import { useCallback, useMemo, useRef } from "react";
import type { PendingChanges } from "./pendingChanges";

const MAX_HISTORY = 200;

export interface ChangeHistory {
  /** The newest changes, including ones emitted but not yet re-rendered. */
  current: () => PendingChanges;
  commit: (next: PendingChanges) => void;
  undo: () => boolean;
  redo: () => boolean;
}

export function useChangeHistory(changes: PendingChanges, onChange: (next: PendingChanges) => void): ChangeHistory {
  const past = useRef<PendingChanges[]>([]);
  const future = useRef<PendingChanges[]>([]);
  const emitted = useRef(changes);
  const seen = useRef(changes);
  const handler = useRef(onChange);
  handler.current = onChange;

  // Idempotent ref sync (safe under double rendering): a prop we did not emit
  // means the parent replaced the changes, so the history no longer applies.
  if (changes !== seen.current) {
    seen.current = changes;
    if (changes !== emitted.current) {
      past.current = [];
      future.current = [];
      emitted.current = changes;
    }
  }

  const emit = useCallback((next: PendingChanges) => {
    emitted.current = next;
    handler.current(next);
  }, []);

  const commit = useCallback(
    (next: PendingChanges) => {
      if (next === emitted.current) return;
      past.current = [...past.current.slice(-(MAX_HISTORY - 1)), emitted.current];
      future.current = [];
      emit(next);
    },
    [emit],
  );

  const step = useCallback(
    (from: { current: PendingChanges[] }, to: { current: PendingChanges[] }) => {
      const target = from.current[from.current.length - 1];
      if (!target) return false;
      from.current = from.current.slice(0, -1);
      to.current = [...to.current, emitted.current];
      emit(target);
      return true;
    },
    [emit],
  );

  return useMemo(
    () => ({ current: () => emitted.current, commit, undo: () => step(past, future), redo: () => step(future, past) }),
    [commit, step],
  );
}
