import { create } from "zustand";
import i18n from "@/i18n";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { describeError } from "@/services/backendErrors";

export interface HistoryEntry {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

interface HistoryStore {
  past: HistoryEntry[];
  future: HistoryEntry[];
  bypassing: boolean;
  suppressing: boolean;
  /** Open `withoutHistory` windows; `suppressing` is derived from it. */
  suppressDepth: number;
  canUndo: boolean;
  canRedo: boolean;
  push: (entry: HistoryEntry) => void;
  /**
   * Runs `fn` with `push` disabled, so a composite action (e.g. a paste) can call
   * several store methods that each record their own entry and still leave a single
   * entry of its own. Depth-counted, so nested and interleaved windows each close
   * only their own. Covers the do-direction only; `bypassing` already suppresses
   * pushes during undo/redo.
   */
  withoutHistory: <T>(fn: () => Promise<T>) => Promise<T>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  clear: () => void;
}

const MAX_HISTORY = 50;

type Direction = "undo" | "redo";

const REVERSE: Record<Direction, Direction> = { undo: "redo", redo: "undo" };

export const useHistoryStore = create<HistoryStore>((set, get) => {
  const step = async (dir: Direction) => {
    const { past, future, bypassing } = get();
    const entry = dir === "undo" ? past[past.length - 1] : future[0];
    if (bypassing || !entry) return;
    const moved = dir === "undo"
      ? { past: past.slice(0, -1), future: [entry, ...future] }
      : { past: [...past, entry], future: future.slice(1) };
    set({ ...moved, bypassing: true, canUndo: false, canRedo: false });
    const { addToast } = useNotificationStore.getState();
    try {
      await entry[dir]();
      const reverse = REVERSE[dir];
      addToast({
        source: APP_SOURCE,
        type: "toast",
        message: i18n.t(dir === "undo" ? "common.toast.undone" : "common.toast.redone", { action: entry.label }),
        severity: "info",
        duration: 6000,
        action: { label: i18n.t(`common.action.${reverse}`), onClick: () => void get()[reverse]() },
      });
    } catch (err) {
      set((s) => (dir === "undo"
        ? { past: [...s.past, entry], future: s.future.slice(1) }
        : { past: s.past.slice(0, -1), future: [entry, ...s.future] }));
      addToast({
        source: APP_SOURCE,
        type: "toast",
        message: i18n.t(dir === "undo" ? "common.toast.undoFailed" : "common.toast.redoFailed", { error: describeError(err, i18n.t) }),
        severity: "error",
        duration: 4000,
      });
    } finally {
      set((s) => ({
        bypassing: false,
        canUndo: s.past.length > 0,
        canRedo: s.future.length > 0,
      }));
    }
  };

  return {
    past: [],
    future: [],
    bypassing: false,
    suppressing: false,
    suppressDepth: 0,
    canUndo: false,
    canRedo: false,

    push: (entry) => {
      if (get().bypassing || get().suppressing) return;
      set((s) => {
        const past = [...s.past, entry].slice(-MAX_HISTORY);
        return { past, future: [], canUndo: true, canRedo: false };
      });
    },

    withoutHistory: async (fn) => {
      set((s) => ({ suppressDepth: s.suppressDepth + 1, suppressing: true }));
      try {
        return await fn();
      } finally {
        set((s) => {
          const suppressDepth = Math.max(0, s.suppressDepth - 1);
          return { suppressDepth, suppressing: suppressDepth > 0 };
        });
      }
    },

    undo: () => step("undo"),
    redo: () => step("redo"),

    clear: () => set({ past: [], future: [], canUndo: false, canRedo: false }),
  };
});
