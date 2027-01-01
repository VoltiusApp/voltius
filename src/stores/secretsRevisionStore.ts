import { create } from "zustand";

/** Goes up when a sync may have changed stored secrets or a form saved some, so an open form reads them again. */
export const useSecretsRevisionStore = create<{ revision: number; bump: () => void }>((set) => ({
  revision: 0,
  bump: () => set((s) => ({ revision: s.revision + 1 })),
}));
