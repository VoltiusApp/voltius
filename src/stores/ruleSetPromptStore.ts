import { create } from "zustand";
import type { RuleSetChange } from "@/services/ruleSetDiff";

export type RuleSetPrompt = { kind: "move"; teamId: string; changes: RuleSetChange[] | null };

interface Pending {
  prompt: RuleSetPrompt;
  windowId?: string | null;
  resolve: (ok: boolean) => void;
}

interface RuleSetPromptState {
  queue: Pending[];
  ask: (prompt: RuleSetPrompt, windowId?: string | null) => Promise<boolean>;
  answer: (ok: boolean) => void;
}

export const useRuleSetPromptStore = create<RuleSetPromptState>((set, get) => ({
  queue: [],
  ask: (prompt, windowId) => new Promise<boolean>((resolve) => set((s) => ({ queue: [...s.queue, { prompt, resolve, windowId }] }))),
  answer: (ok) => {
    const [head, ...rest] = get().queue;
    if (!head) return;
    set({ queue: rest });
    head.resolve(ok);
  },
}));
