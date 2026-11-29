// @vitest-environment jsdom
import { test, expect, beforeEach, vi } from "vitest";
import type { TerminalSession } from "@/types";

const invoke = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { useSessionStore } from "@/stores/sessionStore";
import { openContainerExec, openDockerExec, registerExecSession } from "./execSession";

const parent = { id: "p1", connectionId: "c1", connectionName: "pve", status: "connected", type: "ssh", connectedUsername: "alice" } as TerminalSession;

beforeEach(() => {
  invoke.mockClear();
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => cb());
  useSessionStore.setState({ sessions: [parent], activeSessionId: "p1" });
});

test("an LXC exec child shows the user its parent connected as", async () => {
  await registerExecSession("e1", "pct: 101", { kind: "lxc", vmid: 101, parentSessionId: "p1" });
  expect(useSessionStore.getState().sessions.find((s) => s.id === "e1")?.connectedUsername).toBe("alice");
});

test("a docker exec child joins its parent's connection, active and connected", async () => {
  await registerExecSession("e2", "exec: web", { kind: "docker", containerId: "abc", parentSessionId: "p1" });
  const { sessions, activeSessionId } = useSessionStore.getState();
  expect(activeSessionId).toBe("e2");
  expect(sessions.find((s) => s.id === "e2")).toMatchObject({
    connectionId: "c1",
    connectionName: "exec: web",
    status: "connected",
    containerExec: { kind: "docker", containerId: "abc", parentSessionId: "p1" },
  });
});

const execCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === "container_exec_open").map(([, args]) => args);

test("an LXC shell opens on the parent's connection under the id its tab gets", async () => {
  const id = await openContainerExec("p1", { kind: "lxc", vmid: 101 }, "pct: web");
  expect(execCalls()).toEqual([{ sessionId: id, viaSessionId: "p1", target: { kind: "lxc", vmid: 101 } }]);
  expect(useSessionStore.getState().sessions.find((s) => s.id === id)).toMatchObject({
    connectionName: "pct: web",
    containerExec: { kind: "lxc", vmid: 101, parentSessionId: "p1" },
  });
});

test("a docker exec opened from an LXC tab targets the daemon inside that LXC", async () => {
  const lxc = await openContainerExec("p1", { kind: "lxc", vmid: 101 }, "pct: web");
  const id = await openDockerExec(lxc, "abc", "exec: abc");
  expect(execCalls().at(-1)).toEqual({
    sessionId: id,
    viaSessionId: lxc,
    target: { kind: "docker", containerId: "abc", lxcVmid: 101 },
  });
  expect(useSessionStore.getState().sessions.find((s) => s.id === id)?.containerExec).toMatchObject({ lxcVmid: 101 });
});

test("a failed open adds no tab", async () => {
  invoke.mockRejectedValueOnce(new Error("channel error"));
  await expect(openContainerExec("p1", { kind: "lxc", vmid: 101 }, "pct: web")).rejects.toThrow("channel error");
  expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(["p1"]);
});
