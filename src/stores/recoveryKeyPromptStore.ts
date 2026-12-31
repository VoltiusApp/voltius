import { create } from "zustand";

interface Asked {
  accountId: string;
  /** Null when this device could not read it. */
  key: string | null;
  /** Names the account when it isn't the open one. */
  email?: string | null;
}

interface RecoveryKeyPrompt {
  shown: (Asked & { answer: (goOn: boolean) => void }) | null;
  /** Shows the key; resolves true once the user kept it, or chose to go on without a key that can't be read. */
  ask: (asked: Asked) => Promise<boolean>;
}

export const useRecoveryKeyPrompt = create<RecoveryKeyPrompt>((set, get) => ({
  shown: null,
  ask: (asked) => {
    get().shown?.answer(false);
    return new Promise((resolve) => {
      set({ shown: { ...asked, answer: (goOn) => { set({ shown: null }); resolve(goOn); } } });
    });
  },
}));
