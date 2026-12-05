import { test, expect, vi } from "vitest";
import type { TerminalSession } from "@/types";
import { carriersOf, containerTargetOf, dockerTargetFrom, kubernetesTargetFrom } from "./containerExec";

vi.mock("@/services/dockerEngine", () => ({
  dockerEngineFor: (host?: string) => (host === "podman-host" ? "podman" : undefined),
}));

const tab = (id: string, extra: Partial<TerminalSession> = {}) =>
  ({ id, connectionId: "pve", connectionName: id, status: "connected", type: "ssh", ...extra }) as TerminalSession;

const lxc = tab("lxc", { containerExec: { kind: "lxc", vmid: 101, parentSessionId: "parent" } });

test("a container tab tries its parent, then connected tabs, then the rest of its host", () => {
  const sessions = [
    tab("other"),
    tab("parent"),
    lxc,
    tab("dropped", { status: "connecting" }),
    tab("elsewhere", { connectionId: "nas" }),
    tab("local", { type: "local" }),
  ];
  expect(carriersOf(lxc, sessions)).toEqual(["parent", "other", "dropped"]);
});

test("with its parent closed, a container tab reopens on a sibling container tab", () => {
  const sibling = tab("sibling", { containerExec: { kind: "docker", containerId: "c", parentSessionId: "parent" } });
  expect(carriersOf(lxc, [lxc, sibling])).toEqual(["sibling"]);
  expect(carriersOf(lxc, [lxc])).toEqual([]);
});

test("the backend target drops the parent id", () => {
  expect(containerTargetOf({ kind: "lxc", vmid: 101, parentSessionId: "p" })).toEqual({ kind: "lxc", vmid: 101 });
  expect(containerTargetOf({ kind: "docker", containerId: "c", lxcVmid: 7, parentSessionId: "p" })).toEqual({
    kind: "docker",
    containerId: "c",
    lxcVmid: 7,
  });
});

test("a pod shell keeps its names and runs inside the LXC of the tab it is opened from", () => {
  const pod = { namespace: "ns", pod: "web-0", container: "app" };
  expect(kubernetesTargetFrom(tab("host"), pod)).toEqual({ kind: "kubernetes", ...pod, lxcVmid: undefined });
  expect(kubernetesTargetFrom(lxc, pod).lxcVmid).toBe(101);
  expect(containerTargetOf({ kind: "kubernetes", ...pod, lxcVmid: 101, parentSessionId: "p" })).toEqual({
    kind: "kubernetes",
    ...pod,
    lxcVmid: 101,
  });
});

test("docker runs inside the LXC of the tab it is opened from", () => {
  expect(dockerTargetFrom(tab("host"), "c").lxcVmid).toBeUndefined();
  expect(dockerTargetFrom(lxc, "c").lxcVmid).toBe(101);
  const nested = tab("d", { containerExec: { kind: "docker", containerId: "x", lxcVmid: 101, parentSessionId: "lxc" } });
  expect(dockerTargetFrom(nested, "c").lxcVmid).toBe(101);
});

test("a docker tab opens and redials on the engine picked for its host", () => {
  expect(dockerTargetFrom(tab("host", { connectionId: "podman-host" }), "c").engine).toBe("podman");
  expect(containerTargetOf({ kind: "docker", containerId: "c", parentSessionId: "p" }, "podman-host")).toEqual({
    kind: "docker",
    containerId: "c",
    lxcVmid: undefined,
    engine: "podman",
  });
});
