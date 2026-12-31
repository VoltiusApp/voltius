import { create } from "zustand";

interface RecoveryKeyPrompt {
  shown: { accountId: string; key: string; answer: (saved: boolean) => void } | null;
  /** Shows the key and resolves with whether the user confirmed they saved it. */
  ask: (accountId: string, key: string) => Promise<boolean>;
}

export const useRecoveryKeyPrompt = create<RecoveryKeyPrompt>((set, get) => ({
  shown: null,
  ask: (accountId, key) => {
    get().shown?.answer(false);
    return new Promise((resolve) => {
      set({ shown: { accountId, key, answer: (saved) => { set({ shown: null }); resolve(saved); } } });
    });
  },
}));
