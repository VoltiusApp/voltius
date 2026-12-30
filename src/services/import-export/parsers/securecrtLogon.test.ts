import { describe, expect, it } from "vitest";
import { decodeLoginSecrets } from "@/services/loginSecrets";
import { savedLoginScripts } from "@/services/loginScripts";
import { answersFromLogonActions } from "./securecrtLogon";

const steps = (...rows: [hide: string, expect: string, send: string][]) => rows.map((r) => `${r.join("\x1f")}\x1f`).join("");

/** Each answer as [expect, what it sends], secrets marked. */
function read(text: string, initialReturn = false) {
  const answers = answersFromLogonActions(text, initialReturn);
  if (!answers) return null;
  const secrets = decodeLoginSecrets(answers.login_secrets)!;
  return savedLoginScripts(answers).map((s) => [s.expect, s.source === "secret" ? { secret: secrets.get(s.id) } : s.source ?? s.send]);
}

describe("answersFromLogonActions", () => {
  it("keeps the order and stores both passwords encrypted, not in the answers", () => {
    const text = steps(["0", "sername:", "admin"], ["0", "assword:", "first-fake"], ["0", ">", "enable"], ["0", "assword:", "second-fake"]);
    expect(read(text)).toEqual([
      ["sername:", "admin"], ["assword:", { secret: "first-fake" }], [">", "enable"], ["assword:", { secret: "second-fake" }],
    ]);
    const { login_secrets: _, ...plain } = answersFromLogonActions(text, false)!;
    expect(JSON.stringify(plain)).not.toMatch(/fake/);
  });

  it.each([
    ["an unknown prompt", "0", "Enter value:"],
    ["a prompt in another language", "0", "密码："],
    ["a hidden step at a shell prompt", "1", "Switch>"],
    ["a password prompt that ends like a shell prompt", "0", "Password>"],
    ["a password prompt that names the user", "0", "Password for user:"],
    ["a clipped password prompt with >", "0", "assword>"],
    ["a clipped password prompt that names the user", "0", "assword for user:"],
    ["another word for it", "0", "PW>"],
    ["a password prompt in Spanish that names the user", "0", "Contraseña para user:"],
    ["a command that may hold one", "0", "$"],
  ])("treats %s as a password", (_what, hide, prompt) => {
    expect(read(steps([hide, prompt, "fake"]))?.[0][1]).toEqual({ secret: "fake" });
  });

  it.each(["Username:", "sername:", "ername:", "name:", "Login:", "ogin: ", "login as:", "User ID:", "user"])("reads the reply to %j as a user name", (prompt) => {
    expect(read(steps(["0", prompt, "admin"]))).toEqual([[prompt, "admin"]]);
  });

  it.each(["admin hunter2", "admin/hunter2", "admin:hunter2"])("treats %j at a user name prompt as a password", (send) => {
    expect(read(steps(["0", "login:", send]))?.[0][1]).toEqual({ secret: send });
  });

  it("keeps enable readable at a shell prompt, but not at one that asks for a password", () => {
    expect(read(steps(["0", "Switch>", "enable"]))).toEqual([["Switch>", "enable"]]);
    expect(read(steps(["0", "assword>", "enable"]))?.[0][1]).toEqual({ secret: "enable" });
  });

  it("escapes the text to wait for", () => {
    const [[pattern]] = read(steps(["0", "Switch(config)#", "exit"]))!;
    expect(new RegExp(pattern as string).test("Switch(config)#")).toBe(true);
    expect(new RegExp(pattern as string).test("Switchconfig#")).toBe(false);
  });

  it("presses Enter for an empty reply, and first when the session does", () => {
    expect(read(steps(["0", "any key", ""]), true)).toEqual([["", "enter"], ["any key", "enter"]]);
  });

  it.each([
    ["nothing", ""],
    ["a missing field", "0\x1fsername:\x1f"],
    ["no closing separator", "0\x1fsername:\x1fadmin"],
    ["an unknown first field", steps(["x", "sername:", "admin"])],
    ["a step that waits for nothing", steps(["0", "sername:", "admin"], ["0", "", "fake"])],
    ["an escape in the reply", steps(["0", ">", "enable\\p"])],
    ["a control character", steps(["0", ">\n", "enable"])],
  ])("reads none of the steps with %s", (_what, text) => {
    expect(answersFromLogonActions(text, false)).toBeNull();
  });
});
