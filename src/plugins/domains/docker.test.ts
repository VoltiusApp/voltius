import { describe, test, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const openDockerExec = vi.fn();
vi.mock("@/services/execSession", () => ({
  openDockerExec: (...a: unknown[]) => openDockerExec(...a),
  connectionIdOf: (sessionId: string) => (sessionId === "s1" ? "conn1" : undefined),
}));
const prefs = vi.hoisted(() => ({ byHost: {} as Record<string, "docker" | "podman"> }));
vi.mock("@/services/dockerEngine", () => ({
  dockerEngineFor: (host?: string) => (host ? prefs.byHost[host] : undefined),
  setDockerEngineFor: (host: string | undefined, engine?: "docker" | "podman") => {
    if (!host) return;
    if (engine) prefs.byHost[host] = engine;
    else delete prefs.byHost[host];
  },
}));

import { createDockerAPI } from "./docker";

const fakeStreams = {
  start: vi.fn(async () => "log-1"),
  stop: vi.fn(async () => {}),
  on: vi.fn(async () => () => {}),
};

const T = { sessionId: "s1", isRemote: true, localShell: null };

describe("createDockerAPI", () => {
  beforeEach(() => {
    prefs.byHost = {};
    invoke.mockReset();
    fakeStreams.start.mockClear();
    fakeStreams.stop.mockClear();
    fakeStreams.on.mockClear();
  });

  test("containers.list always requests all containers", async () => {
    invoke.mockResolvedValue([]);
    await createDockerAPI(fakeStreams).containers.list(T);
    expect(invoke).toHaveBeenCalledWith("docker_list_containers", {
      sessionId: "s1",
      isRemote: true,
      localShell: null,
      engine: null,
      all: true,
    });
  });

  test("containers.action spreads the target and forwards the action", async () => {
    invoke.mockResolvedValue(undefined);
    await createDockerAPI(fakeStreams).containers.action(T, "c1", "restart");
    expect(invoke).toHaveBeenCalledWith("docker_container_action", {
      sessionId: "s1",
      isRemote: true,
      localShell: null,
      engine: null,
      containerId: "c1",
      action: "restart",
    });
  });

  // The backend param is named "image" (it reconstructs `docker run` from the
  // container's image ref), not "command" — the public method name wins, the
  // wire key follows the real command.
  test("containers.runCommand sends the command arg under the backend's 'image' key", async () => {
    invoke.mockResolvedValue("docker run …");
    await createDockerAPI(fakeStreams).containers.runCommand(T, "c1", "nginx:latest");
    expect(invoke).toHaveBeenCalledWith("docker_container_run_command", {
      sessionId: "s1",
      isRemote: true,
      localShell: null,
      engine: null,
      containerId: "c1",
      image: "nginx:latest",
    });
  });

  test("images.update forwards the recreate flag", async () => {
    invoke.mockResolvedValue({ image_updated: true, recreated: [], manual: [] });
    await createDockerAPI(fakeStreams).images.update(T, "nginx:latest", true);
    expect(invoke).toHaveBeenCalledWith("docker_update_image", {
      sessionId: "s1",
      isRemote: true,
      localShell: null,
      engine: null,
      image: "nginx:latest",
      recreate: true,
    });
  });

  test("each prune verb targets its own command", async () => {
    invoke.mockResolvedValue("");
    const api = createDockerAPI(fakeStreams);
    await api.images.prune(T);
    await api.volumes.prune(T);
    await api.networks.prune(T);
    await api.system.prune(T);
    expect(invoke.mock.calls.map((c) => c[0])).toEqual([
      "docker_prune_images",
      "docker_prune_volumes",
      "docker_prune_networks",
      "docker_system_prune",
    ]);
  });

  test("system.engine lists the host's engines and selects Docker first", async () => {
    invoke.mockResolvedValue(["docker", "podman"]);
    await expect(createDockerAPI(fakeStreams).system.engine(T)).resolves.toEqual({ available: ["docker", "podman"], selected: "docker" });
    expect(invoke).toHaveBeenCalledWith("docker_engines", { ...T, engine: null });
  });

  test("a host's picked engine rides along on every docker command for that host", async () => {
    const api = createDockerAPI(fakeStreams);
    api.system.selectEngine(T, "podman");
    invoke.mockResolvedValue(["docker", "podman"]);
    await expect(api.system.engine(T)).resolves.toEqual({ available: ["docker", "podman"], selected: "podman" });
    invoke.mockResolvedValue([]);
    await api.containers.list(T);
    expect(invoke).toHaveBeenLastCalledWith("docker_list_containers", { ...T, engine: "podman", all: true });
    await api.logs.start(T, "c1", 10);
    expect(fakeStreams.start).toHaveBeenLastCalledWith("docker-logs", { ...T, engine: "podman", containerId: "c1", tail: 10 });
    await api.containers.list({ ...T, sessionId: "other-host" });
    expect(invoke).toHaveBeenLastCalledWith("docker_list_containers", { ...T, sessionId: "other-host", engine: null, all: true });
  });

  test("a picked engine the host no longer has is forgotten", async () => {
    const api = createDockerAPI(fakeStreams);
    api.system.selectEngine(T, "podman");
    invoke.mockResolvedValue(["docker"]);
    await expect(api.system.engine(T)).resolves.toEqual({ available: ["docker"], selected: "docker" });
    expect(prefs.byHost.conn1).toBeUndefined();
  });

  test("logs.start uses the docker-logs stream kind", async () => {
    await createDockerAPI(fakeStreams).logs.start(T, "c1", 100);
    expect(fakeStreams.start).toHaveBeenCalledWith("docker-logs", {
      sessionId: "s1",
      isRemote: true,
      localShell: null,
      engine: null,
      containerId: "c1",
      tail: 100,
    });
  });

  // Real backend command takes "stackName", not "stack" — src/plugins/docker/services.ts
  // dockerStartStackLogStream confirms the exact key (Step 1 real-signature check).
  test("logs.startStack uses the stack stream kind", async () => {
    await createDockerAPI(fakeStreams).logs.startStack(T, "web", 50);
    expect(fakeStreams.start).toHaveBeenCalledWith("docker-stack-logs", {
      sessionId: "s1",
      isRemote: true,
      localShell: null,
      engine: null,
      stackName: "web",
      tail: 50,
    });
  });

  test("logs.stop and logs.on delegate to the streams primitive", async () => {
    const api = createDockerAPI(fakeStreams);
    await api.logs.stop("log-1");
    expect(fakeStreams.stop).toHaveBeenCalledWith("log-1");
    const cb = vi.fn();
    await api.logs.on("log-1", cb);
    expect(fakeStreams.on).toHaveBeenCalledWith("log-1", cb);
  });

  test("exec.open opens the container's shell on the session's connection", async () => {
    openDockerExec.mockResolvedValue("exec-1");
    await expect(createDockerAPI(fakeStreams).exec.open(T, "0123456789abcdef")).resolves.toBe("exec-1");
    expect(openDockerExec).toHaveBeenCalledWith("s1", "0123456789abcdef", "exec: 0123456789ab");
    await createDockerAPI(fakeStreams).exec.open(T, "c1", "web");
    expect(openDockerExec).toHaveBeenLastCalledWith("s1", "c1", "exec: web");
  });
});
