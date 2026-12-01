import { create } from "zustand";
import type { AuthPromptEvent } from "@/services/authPrompt";

export interface PendingAuthPrompt {
  event: AuthPromptEvent;
  /** Set when a TOTP secret is stored but not filled automatically: the dialog offers it. */
  fillCode: (() => Promise<string>) | null;
  /** Differs for every question, even one asked again word for word. */
  seq: number;
}

interface AuthPromptState {
  /** Open questions by session id (terminal) or connect id (SFTP). */
  prompts: Record<string, PendingAuthPrompt>;
  open: (id: string, prompt: Omit<PendingAuthPrompt, "seq">) => void;
  close: (id: string) => void;
}

let seq = 0;

export const useAuthPromptStore = create<AuthPromptState>((set) => ({
  prompts: {},
  open: (id, prompt) => set((s) => ({ prompts: { ...s.prompts, [id]: { ...prompt, seq: ++seq } } })),
  close: (id) =>
    set((s) => {
      if (!(id in s.prompts)) return s;
      const { [id]: _, ...rest } = s.prompts;
      return { prompts: rest };
    }),
}));
