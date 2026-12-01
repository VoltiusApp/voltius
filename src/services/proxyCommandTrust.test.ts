import { describe, expect, test, vi } from "vitest";
import { BackendError } from "./backendErrors";
import { proxyCommandPromptOf, proxyCommandPromptOfError } from "./proxyCommandTrust";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));

describe("proxyCommandPromptOf", () => {
  const refused = { errorCode: "proxy-command-not-trusted", errorParams: { command: "nc %h %p" } } as const;

  test("offers the command the refusal named", () => {
    const retry = vi.fn();
    expect(proxyCommandPromptOf(refused, retry)).toEqual({ command: "nc %h %p", retry });
  });

  test("offers nothing for another failure or a refusal without its command", () => {
    expect(proxyCommandPromptOf({ ...refused, errorCode: "connection-refused" }, vi.fn())).toBeUndefined();
    expect(proxyCommandPromptOf({ ...refused, errorParams: undefined }, vi.fn())).toBeUndefined();
    expect(proxyCommandPromptOf({ ...refused, errorParams: { command: "" } }, vi.fn())).toBeUndefined();
  });

  test("reads a thrown refusal", () => {
    const err = new BackendError("proxy-command-not-trusted", "refused", { command: "nc %h %p" });
    expect(proxyCommandPromptOfError(err, vi.fn())?.command).toBe("nc %h %p");
    expect(proxyCommandPromptOfError(new Error("refused"), vi.fn())).toBeUndefined();
  });
});
