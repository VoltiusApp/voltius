import { describe, expect, it, vi } from "vitest";

vi.mock("@/i18n", () => ({ default: { t: (k: string, o?: Record<string, string>) => (o ? `${k} ${JSON.stringify(o)}` : k) } }));

import type { CommandRegion } from "@/components/terminal/commandMarks";
import type { Connection, Snippet } from "@/types";
import {
  decodeSudoPassword, editedSudoPassword, encodeSudoPassword, planSudoPassword, shellState, summarizeSudoPlans,
  sudoPasswordUse, type SudoDeps, type SudoTarget,
} from "./sudoPassword";

const script = (...contents: string[]) => ({ steps: contents.map((content) => ({ kind: "script", content })) }) as Pick<Snippet, "steps">;

describe("sudoPasswordUse", () => {
  it("accepts the token alone, surrounding whitespace included", () => {
    expect(sudoPasswordUse(script("  {{connection.sudo_password}}\n"))).toBe("alone");
  });

  it("refuses the token among other text or steps", () => {
    expect(sudoPasswordUse(script("echo {{connection.sudo_password}} | sudo -S true"))).toBe("mixed");
    expect(sudoPasswordUse(script("{{connection.sudo_password}}", "ls"))).toBe("mixed");
    expect(sudoPasswordUse(script("{{connection.sudo_password}}{{connection.sudo_password}}"))).toBe("mixed");
  });

  it("ignores snippets without it", () => {
    expect(sudoPasswordUse(script("sudo apt upgrade {{connection.host}}"))).toBeNull();
  });
});

describe("stored sudo password", () => {
  it("round-trips a password and the login switch, never keeping a password beside the switch", () => {
    expect(decodeSudoPassword(encodeSudoPassword({ password: "pw", useLogin: false }))).toEqual({ password: "pw", useLogin: false });
    expect(decodeSudoPassword(encodeSudoPassword({ password: "pw", useLogin: true }))).toEqual({ password: "", useLogin: true });
    expect(encodeSudoPassword({ password: "pw", useLogin: true })).not.toContain("pw");
  });

  it("reads nothing from a malformed or empty value", () => {
    for (const v of [null, "", "pw", "{}", '{"v":2,"password":"pw"}', '{"v":1,"password":""}']) {
      expect(decodeSudoPassword(v), String(v)).toBeNull();
    }
  });

  it("saves only a dirty, personal edit, and clears an empty one", () => {
    expect(editedSudoPassword(false, false, "pw", false)).toBeNull();
    expect(editedSudoPassword(true, true, "pw", false)).toBeNull();
    expect(editedSudoPassword(true, false, "", false)).toBe("");
    expect(decodeSudoPassword(editedSudoPassword(true, false, "pw", false))).toEqual({ password: "pw", useLogin: false });
    expect(decodeSudoPassword(editedSudoPassword(true, false, "", true))).toEqual({ password: "", useLogin: true });
  });
});

describe("shellState", () => {
  const region = (over: Partial<CommandRegion>): CommandRegion => ({
    promptLine: 0, input: null, outputLine: null, endLine: null, exitCode: null, startedAt: null, endedAt: null, ...over,
  });

  it("is unknown without OSC 133 marks", () => expect(shellState([], true)).toBe("unknown"));
  it("is asking when a running command shows a password prompt", () => expect(shellState([region({ outputLine: 1, startedAt: 1 })], true)).toBe("asking"));
  it("is unknown while a command runs without one, as in the shell sudo su opened", () => {
    expect(shellState([region({ outputLine: 1, startedAt: 1 })], false)).toBe("unknown");
  });
  it("is at the prompt once the command ended", () => {
    expect(shellState([region({ outputLine: 1, startedAt: 1, endedAt: 2 }), region({ promptLine: 3 })], true)).toBe("prompt");
  });
});

describe("planSudoPassword", () => {
  const web = { id: "c1", host: "10.0.0.1" } as Connection;
  const target = (over: Partial<SudoTarget> = {}): SudoTarget => ({ id: "s1", type: "ssh", connectionId: "c1", connectionName: "web", ...over });
  const deps = (over: Partial<SudoDeps> = {}): SudoDeps => ({
    connectionOf: (id) => (id === "c1" ? web : undefined),
    readStored: async () => encodeSudoPassword({ password: "pw", useLogin: false }),
    loginPassword: async () => "login-pw",
    shellStateOf: () => "asking",
    ...over,
  });

  it("sends the host's own password when it is asked for", async () => {
    expect(await planSudoPassword(target(), deps())).toMatchObject({ kind: "send", password: "pw" });
  });

  it("uses the login password only when the host opted in", async () => {
    const login = deps({ readStored: async () => encodeSudoPassword({ password: "", useLogin: true }) });
    expect(await planSudoPassword(target(), login)).toMatchObject({ kind: "send", password: "login-pw" });
  });

  it("never sends to a shell sitting at its prompt, and never reads the secret for it", async () => {
    const readStored = vi.fn(async () => "x");
    expect(await planSudoPassword(target(), deps({ shellStateOf: () => "prompt", readStored }))).toMatchObject({ kind: "skip", reason: "atPrompt" });
    expect(readStored).not.toHaveBeenCalled();
  });

  it("asks first when nothing shows a password prompt", async () => {
    expect(await planSudoPassword(target(), deps({ shellStateOf: () => "unknown" }))).toMatchObject({ kind: "ask", password: "pw" });
  });

  it("skips non-SSH terminals and hosts with nothing usable stored", async () => {
    expect(await planSudoPassword(target({ type: "local" }), deps())).toMatchObject({ kind: "skip", reason: "notSsh" });
    expect(await planSudoPassword(target(), deps({ readStored: async () => null }))).toMatchObject({ kind: "skip", reason: "noPassword" });
    expect(await planSudoPassword(target(), deps({ readStored: async () => { throw new Error("locked"); } })))
      .toMatchObject({ kind: "skip", reason: "noPassword" });
    const noLogin = deps({ readStored: async () => encodeSudoPassword({ password: "", useLogin: true }), loginPassword: async () => null });
    expect(await planSudoPassword(target(), noLogin)).toMatchObject({ kind: "skip", reason: "noPassword" });
  });
});

describe("summarizeSudoPlans", () => {
  const t = (name: string): SudoTarget => ({ id: name, type: "ssh", connectionId: name, connectionName: name });

  it("is a success only when every terminal got it", () => {
    expect(summarizeSudoPlans([{ kind: "send", target: t("a"), password: "x" }]).severity).toBe("success");
  });

  it("names what was skipped and what waits for confirmation, never the password", () => {
    const s = summarizeSudoPlans([
      { kind: "send", target: t("a"), password: "secret-a" },
      { kind: "skip", target: t("b"), reason: "atPrompt" },
      { kind: "ask", target: t("c"), password: "secret-c" },
    ]);
    expect(s.severity).toBe("warning");
    expect(s.ask.map((p) => p.target.id)).toEqual(["c"]);
    expect(s.message).toContain("snippets.sudo.skipped.atPrompt");
    expect(s.message).not.toMatch(/secret-/);
  });

  it("is an error when nothing was sent or offered", () => {
    expect(summarizeSudoPlans([{ kind: "skip", target: t("a"), reason: "noPassword" }]).severity).toBe("error");
  });
});
