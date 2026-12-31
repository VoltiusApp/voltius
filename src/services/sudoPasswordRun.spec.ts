import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Snippet, TerminalSession } from "@/types";

const h = vi.hoisted(() => ({
  send: vi.fn(async (_id: string, _type: string, _data: Uint8Array) => {}),
  notify: vi.fn(),
  secrets: {} as Record<string, string>,
  regions: {} as Record<string, unknown[]>,
  asked: true,
  controlledElsewhere: new Set<string>(),
  notSaved: new Set<string>(),
  granted: true,
}));

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/stores/connectionStore", () => ({
  allConnections: () => [],
  findAnyConnection: (id: string) => (id.startsWith("c") ? { id, host: id } : undefined),
}));
vi.mock("@/stores/sessionStore", () => ({ encodeSessionText: (_id: string, text: string) => new TextEncoder().encode(text) }));
vi.mock("@/services/sessionInput", () => ({ sendSessionInput: h.send }));
vi.mock("@/services/broadcast", () => ({ hasInputControl: (id: string) => !h.controlledElsewhere.has(id) }));
vi.mock("@/services/snippetInject", () => ({ injectTargets: <T>(targets: T[]) => targets }));
vi.mock("@/services/snippetTargets", () => ({ targetBlock: (_s: Snippet, id: string) => (h.notSaved.has(id) ? "blocked" : null) }));
vi.mock("@/services/snippetSequence", () => ({ notifySnippets: h.notify }));
vi.mock("@/services/vault", () => ({ getSecret: async (key: string) => h.secrets[key] ?? null }));
vi.mock("@/services/permissionsFromStores", () => ({ canFromStoresAsync: async () => () => h.granted }));
vi.mock("@/services/loadedIdentities", () => ({ findLoadedIdentity: () => undefined }));
vi.mock("@/services/credentials", () => ({ resolveConnectionCredentials: async () => ({ password: "login-pw" }) }));
vi.mock("@/hooks/useTerminal", () => ({ getCommandRegions: (id: string) => h.regions[id] ?? [], cursorAtPasswordPrompt: () => h.asked }));

import { runSudoPasswordSnippet } from "./sudoPasswordRun";
import { encodeSudoPassword } from "./sudoPassword";

const running = [{ promptLine: 0, input: null, outputLine: 1, endLine: null, exitCode: null, startedAt: 1, endedAt: null }];
const atPrompt = [{ ...running[0], endedAt: 2 }];
const sudoSnippet = { id: "sn", name: "sudo", steps: [{ kind: "script", content: "{{connection.sudo_password}}" }] } as Snippet;
const pane = (id: string, connectionId: string): TerminalSession =>
  ({ id, type: "ssh", connectionId, connectionName: id }) as TerminalSession;
const typed = () => h.send.mock.calls.map(([id, , data]) => [id, new TextDecoder().decode(data)]);

describe("runSudoPasswordSnippet", () => {
  beforeEach(() => {
    h.send.mockClear();
    h.notify.mockClear();
    h.asked = true;
    h.granted = true;
    h.controlledElsewhere = new Set();
    h.notSaved = new Set();
    h.secrets = {
      "sudo_password:c1": encodeSudoPassword({ password: "pw-1", useLogin: false }),
      "sudo_password:c2": encodeSudoPassword({ password: "", useLogin: true }),
    };
    h.regions = { a: running, b: running };
  });

  it("types each host's own password plus Enter, straight to the session", async () => {
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1"), pane("b", "c2")], true);
    expect(typed()).toEqual([["a", "pw-1\r"], ["b", "login-pw\r"]]);
  });

  it("does not type a login password the caller may not see", async () => {
    h.granted = false;
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1"), pane("b", "c2")], true);
    expect(typed()).toEqual([["a", "pw-1\r"]]);
  });

  it("leaves out a broadcast pane whose host the snippet is not saved for", async () => {
    h.notSaved = new Set(["c2"]);
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1"), pane("b", "c2")], true);
    expect(typed()).toEqual([["a", "pw-1\r"]]);
  });

  it("asks first for the terminals it is told to ask about", async () => {
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1"), pane("b", "c2")], true, (id) => id === "b");
    expect(typed()).toEqual([["a", "pw-1\r"]]);
    (h.notify.mock.calls[0][3] as { onClick: () => void }).onClick();
    await vi.waitFor(() => expect(typed()).toEqual([["a", "pw-1\r"], ["b", "login-pw\r"]]));
  });

  it("insert types the password without Enter", async () => {
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1")], false);
    expect(typed()).toEqual([["a", "pw-1"]]);
  });

  it("skips a shell back at its prompt, so the password never lands on a command line", async () => {
    h.regions.b = atPrompt;
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1"), pane("b", "c1")], true);
    expect(typed()).toEqual([["a", "pw-1\r"]]);
    expect(h.notify).toHaveBeenCalledWith(expect.any(String), "warning", 8000, undefined);
  });

  it.each([
    ["a shell without marks", () => { h.regions = {}; }],
    ["a shell another command opened", () => { h.asked = false; }],
  ])("sends to %s only after Send anyway", async (_name, arrange) => {
    arrange();
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1")], true);
    expect(h.send).not.toHaveBeenCalled();
    const action = h.notify.mock.calls[0][3] as { onClick: () => void };
    action.onClick();
    await vi.waitFor(() => expect(typed()).toEqual([["a", "pw-1\r"]]));
  });

  it("sends nothing into a terminal someone else controls", async () => {
    h.controlledElsewhere = new Set(["a"]);
    await runSudoPasswordSnippet(sudoSnippet, [pane("a", "c1")], true);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("refuses a snippet that mixes the variable with other text", async () => {
    const mixed = { ...sudoSnippet, steps: [{ kind: "script", content: "echo {{connection.sudo_password}}" }] } as Snippet;
    await runSudoPasswordSnippet(mixed, [pane("a", "c1")], true);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith("snippets.sudo.mixed", "error");
  });
});
