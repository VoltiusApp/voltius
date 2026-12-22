// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@/lib/invoke", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { useSessionStore } from "./sessionStore";

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async () => undefined);
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});

test("beginLocalCommand spawns the fixed executable with args/env/key, bypassing the shell policy", async () => {
  const args = ["-oX", "-i", "{keyFile}", "u@h"];
  const id = useSessionStore.getState().beginLocalCommand({
    command: "/usr/bin/sftp", args, env: { FOO: "bar" }, cwd: "/tmp", title: "sftp_prod", keyContent: "KEY",
  });
  await new Promise((r) => setTimeout(r, 0));

  const call = invoke.mock.calls.find(([cmd]) => cmd === "local_connect");
  expect(call?.[1]).toMatchObject({
    sessionId: id, shell: "/usr/bin/sftp", cwd: "/tmp", shellIntegration: false, args, env: { FOO: "bar" }, keyContent: "KEY",
  });
  expect(invoke.mock.calls.some(([cmd]) => cmd === "local_list_shells")).toBe(false);

  const session = useSessionStore.getState().sessions.find((s) => s.id === id)!;
  expect(session).toMatchObject({ type: "local", connectionName: "sftp_prod", localCommand: "/usr/bin/sftp", localArgs: args, status: "connected" });
});
