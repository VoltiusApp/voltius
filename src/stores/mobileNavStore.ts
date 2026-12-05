import { create } from "zustand";
import {
  droppedDatabaseSessions, handleBack, initialMobileNavState,
  type MobileNavState, type MobileScreen, type MobileSheet, type MobileTab,
} from "./mobileNavCore";

interface MobileNavStore extends MobileNavState {
  /** Last tab that wasn't "terminal"; the immersive exit chevron returns here. Store-only (not in MobileNavState). */
  lastNonTerminalTab: MobileTab;
  /** Hosts-screen search query, kept here so it survives the screen unmounting on tab switch. Store-only. */
  hostSearch: string;
  setHostSearch: (q: string) => void;
  previewReturn: { tab: MobileTab; stack: MobileScreen[] } | null;
  setPreviewReturn: (v: { tab: MobileTab; stack: MobileScreen[] } | null) => void;
  setTab: (tab: MobileTab) => void;
  push: (screen: MobileScreen) => void;
  pop: () => void;
  openSheet: (sheet: NonNullable<MobileSheet>) => void;
  closeSheet: () => void;
  /** Returns true if back was consumed (sheet/stack/tab), false at root. */
  back: () => boolean;
}

export const tabState = (s: Pick<MobileNavStore, "lastNonTerminalTab">, tab: MobileTab, stack: MobileScreen[] = []) => ({
  tab,
  stack,
  sheet: null,
  lastNonTerminalTab: tab === "terminal" ? s.lastNonTerminalTab : tab,
});

let databaseCloseGuard: (sessionIds: string[]) => boolean = () => false;

/** `guard` returns true to keep the database screens it was given (it asks the user instead). */
export const setDatabaseCloseGuard = (guard: (sessionIds: string[]) => boolean): void => {
  databaseCloseGuard = guard;
};

export const useMobileNavStore = create<MobileNavStore>()((set, get) => {
  const held = (stack: MobileScreen[]): boolean => {
    const dropped = droppedDatabaseSessions(get().stack, stack);
    return dropped.length > 0 && databaseCloseGuard(dropped);
  };
  return {
    ...initialMobileNavState,
    lastNonTerminalTab: "hosts",
    hostSearch: "",
    setHostSearch: (q) => set({ hostSearch: q }),
    previewReturn: null,
    setPreviewReturn: (v) => set({ previewReturn: v }),
    setTab: (tab) => {
      if (!held([])) set((s) => tabState(s, tab));
    },
    push: (screen) => set((s) => ({ stack: [...s.stack, screen], sheet: null })),
    pop: () => {
      const stack = get().stack.slice(0, -1);
      if (!held(stack)) set({ stack });
    },
    openSheet: (sheet) => set({ sheet }),
    closeSheet: () => set({ sheet: null }),
    back: () => {
      const { tab, stack, sheet } = get();
      const r = handleBack({ tab, stack, sheet });
      if (r.handled && !held(r.state.stack)) set(r.state);
      return r.handled;
    },
  };
});
