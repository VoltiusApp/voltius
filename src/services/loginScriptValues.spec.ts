import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, LoginScript, LoginScriptSource } from "@/types";

const h = vi.hoisted(() => ({
  credentials: vi.fn(async (): Promise<{ username: string; password?: string }> => ({ username: "admin", password: "login-pw" })),
  getSecret: vi.fn(async (_key: string): Promise<string | null> => null),
}));
vi.mock("@/services/credentials", () => ({ resolveConnectionCredentials: h.credentials }));
vi.mock("@/services/vault", () => ({ getSecret: h.getSecret }));

import { resolveLoginScripts } from "./loginScriptValues";

const host = { id: "c1" } as Connection;
const step = (id: string, source?: LoginScriptSource): LoginScript => ({ id, expect: "x", send: source ? "" : "enable", ...(source && { source }) });

beforeEach(() => {
  vi.clearAllMocks();
  h.credentials.mockResolvedValue({ username: "admin", password: "login-pw" });
  h.getSecret.mockResolvedValue(JSON.stringify({ v: 1, values: { d: "enable-pw" } }));
});

describe("resolveLoginScripts", () => {
  it("gives each answer its own value, so two password prompts get different ones", async () => {
    const steps = await resolveLoginScripts(host, [step("a", "username"), step("b", "password"), step("c"), step("d", "secret")]);
    expect(steps.map((s) => s.send)).toEqual(["admin", "login-pw", "enable", "enable-pw"]);
    expect(steps.some((s) => s.missing)).toBe(false);
    expect(h.getSecret).toHaveBeenCalledWith("login_secrets:c1");
  });

  it("reads nothing when every answer is text", async () => {
    await resolveLoginScripts(host, [step("c")]);
    expect(h.credentials).not.toHaveBeenCalled();
    expect(h.getSecret).not.toHaveBeenCalled();
  });

  it("takes the login the session itself uses over the host's saved one", async () => {
    const steps = await resolveLoginScripts(host, [step("a", "username"), step("b", "password")], { username: "other", password: undefined });
    expect(steps.map((s) => [s.send, !!s.missing])).toEqual([["other", false], ["", true]]);
    expect(h.credentials).not.toHaveBeenCalled();
  });

  it("marks a source only a newer version knows", async () => {
    expect((await resolveLoginScripts(host, [step("a", "token" as LoginScriptSource)]))[0].missing).toBe(true);
  });

  it("marks a secret stored in a form it can't read", async () => {
    h.getSecret.mockResolvedValue('{"v":2,"values":{"d":"enable-pw"}}');
    expect((await resolveLoginScripts(host, [step("d", "secret")]))[0].missing).toBe(true);
  });

  it("needs no value for Enter alone", async () => {
    const steps = await resolveLoginScripts(host, [step("a", "enter")]);
    expect(steps[0]).toMatchObject({ send: "" });
    expect(steps[0].missing).toBeUndefined();
  });

  it("marks answers whose value isn't saved", async () => {
    h.credentials.mockResolvedValue({ username: "" });
    const steps = await resolveLoginScripts(host, [step("a", "username"), step("b", "password"), step("c"), step("other", "secret")]);
    expect(steps.map((s) => !!s.missing)).toEqual([true, true, false, true]);
  });

  it("marks answers whose value can't be read, and doesn't throw", async () => {
    h.credentials.mockRejectedValue(new Error("vault locked"));
    h.getSecret.mockRejectedValue(new Error("vault locked"));
    const steps = await resolveLoginScripts(host, [step("b", "password"), step("d", "secret")]);
    expect(steps.map((s) => !!s.missing)).toEqual([true, true]);
  });
});
