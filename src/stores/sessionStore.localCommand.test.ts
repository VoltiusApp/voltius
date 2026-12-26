// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@/lib/invoke", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { spawnLocalSession, useSessionStore } from "./sessionStore";

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async () => undefined);
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});

test("beginLocalCommand spawns the fixed executable with args/env/key", async () => {
  const args = ["-oX", "-i", "{keyFile}", "u@h"];
  const id = useSessionStore.getState().beginLocalCommand({
    command: "/usr/bin/sftp", args, env: { FOO: "bar" }, cwd: "/tmp", title: "sftp_prod", keyContent: "KEY",
  });
  await new Promise((r) => setTimeout(r, 0));

  const call = invoke.mock.calls.find(([cmd]) => cmd === "local_connect");
  expect(call?.[1]).toMatchObject({
    sessionId: id, shell: "/usr/bin/sftp", cwd: "/tmp", shellIntegration: false, args, env: { FOO: "bar" }, keyContent: "KEY",
  });

  const session = useSessionStore.getState().sessions.find((s) => s.id === id)!;
  expect(session).toMatchObject({ type: "local", connectionName: "sftp_prod", localCommand: "/usr/bin/sftp", localArgs: args, status: "connected" });
  expect(session.localShell).toBeUndefined();
});

test("closing a local command tab whose command failed still disconnects it", async () => {
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "local_connect") throw new Error("sftp exited");
  });
  const id = useSessionStore.getState().beginLocalCommand({
    command: "/usr/bin/sftp", args: ["host"], title: "sftp",
  });
  await new Promise((r) => setTimeout(r, 0));
  expect(useSessionStore.getState().sessions.find((s) => s.id === id)?.status).toBe("error");

  const { closeSession } = await import("@/services/closeSession");
  await closeSession(id);
  expect(invoke).toHaveBeenCalledWith("local_disconnect", { sessionId: id });
});

test("a command tab closed while still starting is disconnected when the spawn resolves", async () => {
  let finish: () => void = () => {};
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "local_connect") return new Promise<void>((resolve) => { finish = resolve; });
    return Promise.resolve(undefined);
  });
  const spawn = spawnLocalSession("starting", { shell: "/usr/bin/sftp", shellIntegration: false, args: ["host"] });
  await new Promise((r) => setTimeout(r, 0));
  // The tab was removed before local_connect resolved.
  finish();
  await spawn;
  expect(invoke).toHaveBeenCalledWith("local_disconnect", { sessionId: "starting" });
});
