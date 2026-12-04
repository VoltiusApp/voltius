import { create } from "zustand";

interface TransactionCloseStore {
  pending: string[] | null;
  ask(ids: string[]): void;
  clear(): void;
}

export const useTransactionCloseStore = create<TransactionCloseStore>((set) => ({
  pending: null,
  ask: (ids) => set((state) => ({ pending: [...new Set([...(state.pending ?? []), ...ids])] })),
  clear: () => set({ pending: null }),
}));
