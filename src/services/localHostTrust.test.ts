import { describe, expect, test, vi } from "vitest";
import { BackendError } from "./backendErrors";
import { localHostPromptOf, localHostPromptOfError } from "./localHostTrust";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));

describe("localHostPromptOf", () => {
  const refused = {
    errorCode: "local-host-not-trusted",
    errorParams: { command: "{\"shell\":\"/bin/zsh\"}", details: "Shell: /bin/zsh" },
  } as const;

  test("offers the settings the refusal named", () => {
    const retry = vi.fn();
    expect(localHostPromptOf(refused, retry)).toEqual({
      command: "{\"shell\":\"/bin/zsh\"}",
      details: "Shell: /bin/zsh",
      retry,
    });
  });

  test("offers nothing for another failure or a refusal without its key or details", () => {
    expect(localHostPromptOf({ ...refused, errorCode: "connection-refused" }, vi.fn())).toBeUndefined();
    expect(localHostPromptOf({ ...refused, errorParams: { command: "k" } }, vi.fn())).toBeUndefined();
    expect(localHostPromptOf({ ...refused, errorParams: { details: "d" } }, vi.fn())).toBeUndefined();
  });

  test("reads a thrown refusal", () => {
    const err = new BackendError("local-host-not-trusted", "refused", {
      command: "{\"shell\":\"/bin/zsh\"}",
      details: "Shell: /bin/zsh",
    });
    expect(localHostPromptOfError(err, vi.fn())?.details).toBe("Shell: /bin/zsh");
    expect(localHostPromptOfError(new Error("refused"), vi.fn())).toBeUndefined();
  });
});
