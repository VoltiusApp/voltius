import { create } from "zustand";
import type { AuthPromptEvent } from "@/services/authPrompt";

export interface PendingAuthPrompt {
  event: AuthPromptEvent;
  /** Set when a TOTP secret is stored but not filled automatically: the dialog offers it. */
  fillCode: (() => Promise<string>) | null;
}

interface AuthPromptState {
  /** Open questions by session id (terminal) or connect id (SFTP). */
  prompts: Record<string, PendingAuthPrompt>;
  open: (id: string, prompt: PendingAuthPrompt) => void;
  close: (id: string) => void;
}

export const useAuthPromptStore = create<AuthPromptState>((set) => ({
  prompts: {},
  open: (id, prompt) => set((s) => ({ prompts: { ...s.prompts, [id]: prompt } })),
  close: (id) =>
    set((s) => {
      if (!(id in s.prompts)) return s;
      const { [id]: _, ...rest } = s.prompts;
      return { prompts: rest };
    }),
}));
