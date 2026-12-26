import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  emit: (_payload: unknown): void => {},
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, handler: (e: { payload: unknown }) => void) => {
    h.emit = (payload) => handler({ payload });
    return () => {};
  },
}));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));

import { inBackground, withAuthPrompts } from "./authPrompt";
import { useAuthPromptStore } from "@/stores/authPromptStore";

const event = (agent: "waiting" | "done") => ({
  session_id: "s1", hop: { host: "h", port: 22, jump_index: null }, name: "", instruction: "", prompts: [], agent,
});
const shown = () => useAuthPromptStore.getState().prompts.s1?.event.agent;

beforeEach(() => vi.clearAllMocks());

async function whileWaiting(): Promise<void> {
  await withAuthPrompts("ssh-auth-prompt", "s1", () => undefined, async () => {
    h.emit(event("waiting"));
    expect(shown()).toBe("waiting");
    h.emit(event("done"));
    expect(shown()).toBeUndefined();
  });
  // An answer of any kind would end the wait as a cancel.
  expect(h.invoke).not.toHaveBeenCalled();
}

test("a waiting agent is shown until it is done, and never answered", whileWaiting);
test("also during a reconnect nobody asked for", () => inBackground("s1", whileWaiting));
