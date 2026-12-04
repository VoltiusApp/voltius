import { create } from "zustand";

interface TransactionCloseStore {
  pending: string[] | null;
  /** Confirming quits the app rather than closing the pending sessions. */
  quit: boolean;
  ask(ids: string[], quit?: boolean): void;
  /** Forgets `ids`, clearing once none is left. */
  drop(ids: string[]): void;
  clear(): void;
}

export const useTransactionCloseStore = create<TransactionCloseStore>((set) => ({
  pending: null,
  quit: false,
  ask: (ids, quit = false) => set((state) => ({ pending: [...new Set([...(state.pending ?? []), ...ids])], quit: state.quit || quit })),
  drop: (ids) => set((state) => {
    const rest = (state.pending ?? []).filter((id) => !ids.includes(id));
    return rest.length > 0 ? { pending: rest } : { pending: null, quit: false };
  }),
  clear: () => set({ pending: null, quit: false }),
}));
