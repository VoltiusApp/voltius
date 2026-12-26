import { create } from "zustand";

interface UnsavedCloseStore {
  pending: string[] | null;
  ask(ids: string[]): void;
  clear(): void;
}

export const useUnsavedCloseStore = create<UnsavedCloseStore>((set) => ({
  pending: null,
  ask: (ids) => set((state) => ({ pending: [...new Set([...(state.pending ?? []), ...ids])] })),
  clear: () => set({ pending: null }),
}));
