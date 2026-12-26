import type { TFunction } from "i18next";
import { describe, expect, test, vi } from "vitest";
import { localHostDetails, localHostPromptOf } from "./localHostTrust";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));

describe("localHostPromptOf", () => {
  const refused = {
    errorCode: "local-host-not-trusted",
    errorParams: { command: "{\"shell\":\"/bin/zsh\"}" },
  } as const;

  test("offers the settings the refusal named", () => {
    const retry = vi.fn();
    expect(localHostPromptOf(refused, retry)).toEqual({ command: "{\"shell\":\"/bin/zsh\"}", retry });
  });

  test("offers nothing for another failure or a refusal without its key", () => {
    expect(localHostPromptOf({ ...refused, errorCode: "connection-refused" }, vi.fn())).toBeUndefined();
    expect(localHostPromptOf({ ...refused, errorParams: {} }, vi.fn())).toBeUndefined();
  });
});

describe("localHostDetails", () => {
  const t = ((key: string) => key.split(".").pop()) as unknown as TFunction;

  test("shows every configured part, environment values quoted", () => {
    const key = JSON.stringify({ shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach", env: { LD_PRELOAD: "/tmp/x.so" } });
    expect(localHostDetails(key, t).split("\n")).toEqual([
      "localShell: /bin/zsh",
      "localCwd: ~/work",
      "localStartupCommand: tmux attach",
      "environmentVariables:",
      "  \"LD_PRELOAD\" = \"/tmp/x.so\"",
    ]);
  });

  test("names what is left unset", () => {
    expect(localHostDetails("{}", t).split("\n")).toEqual([
      "localShell: (localDefaultShell)",
      "localCwd: (localHostHomeDirectory)",
      "localStartupCommand: (localHostNone)",
      "environmentVariables: (localHostNone)",
    ]);
  });
});
