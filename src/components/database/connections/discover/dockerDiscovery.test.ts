import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DiscoveredDatabase } from "@/lib/database/discovery";

const h = vi.hoisted(() => ({ invoke: vi.fn(), ensure: vi.fn(), save: vi.fn(), find: vi.fn() }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("../openConnection", () => ({ ensureSshSession: h.ensure }));
vi.mock("@/lib/database/profiles", () => ({ saveConnection: h.save }));
vi.mock("@/stores/connectionStore", () => ({ findAnyConnection: h.find }));

import { discoverDatabases, DockerDiscoveryError, saveDiscovered } from "./dockerDiscovery";

const ok = (stdout: string) => ({ stdout, stderr: "", code: 0, timedOut: false, truncated: false, cancelled: false });
const inspect = JSON.stringify([
  {
    Id: "abcdef0123456789",
    Name: "/pg",
    State: { Running: true },
    Config: { Image: "postgres:16", Env: ["POSTGRES_PASSWORD=pw"], Labels: { "coolify.managed": "true", "coolify.projectName": "Shop", "coolify.resourceName": "db" } },
    NetworkSettings: { Ports: {}, Networks: { coolify: { IPAddress: "10.0.1.2" } } },
  },
]);

function found(overrides: Partial<DiscoveredDatabase> = {}): DiscoveredDatabase {
  return {
    containerId: "abcdef012345",
    containerName: "pg",
    image: "postgres:16",
    engine: "postgresql",
    name: "Shop · db",
    folder: "Shop",
    environment: "production",
    host: "10.0.1.2",
    port: 5432,
    reachableVia: "network",
    networkName: "coolify",
    trafficStaysOnHost: true,
    database: "postgres",
    user: "postgres",
    password: "pw",
    coolify: { project: "Shop", resource: "db" },
    warnings: [],
    ...overrides,
  };
}

const choice = { selected: true, name: "Shop DB", environment: "staging" as const, folder: " Shop " };

beforeEach(() => {
  vi.resetAllMocks();
  h.ensure.mockResolvedValue("ssh-1");
  h.find.mockReturnValue({ id: "host-1", name: "web-01", host: "web.example", username: "deploy" });
});

describe("discoverDatabases", () => {
  test("runs one docker command on the background SSH session and parses it", async () => {
    h.invoke.mockResolvedValue(ok(inspect));
    const steps: string[] = [];
    const rows = await discoverDatabases("host-1", (step) => steps.push(step));
    expect(steps).toEqual(["ssh", "docker"]);
    expect(h.ensure).toHaveBeenCalledWith("host-1");
    const [command, { request }] = h.invoke.mock.calls[0];
    expect(command).toBe("host_exec");
    expect(request).toMatchObject({ sessionId: "ssh-1", isRemote: true, stream: false, localShell: null });
    expect(request.command).toContain("docker inspect");
    expect(rows[0]).toMatchObject({ name: "Shop · db", host: "10.0.1.2", password: "pw" });
  });

  test("explains a docker socket permission problem", async () => {
    h.invoke.mockResolvedValue({
      ...ok(""),
      code: 1,
      stderr: "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock",
    });
    const error = await discoverDatabases("host-1", () => {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DockerDiscoveryError);
    expect((error as DockerDiscoveryError).failure).toBe("permission");
  });

  test("reports a missing docker CLI and a timeout", async () => {
    h.invoke.mockResolvedValueOnce({ ...ok(""), code: 127, stderr: "__VOLTIUS_NO_DOCKER__" });
    await expect(discoverDatabases("host-1", () => {})).rejects.toMatchObject({ failure: "missing", detail: "" });
    h.invoke.mockResolvedValueOnce({ ...ok(""), timedOut: true, code: null });
    await expect(discoverDatabases("host-1", () => {})).rejects.toMatchObject({ failure: "timeout" });
  });
});

describe("saveDiscovered", () => {
  test("requires TLS when the container network may leave the host", async () => {
    h.save.mockImplementation(async (scope: string, details: object) => ({ ...details, scope, id: "new", revision: 1 }));
    await saveDiscovered(
      [{ found: found({ networkName: "swarm-net", trafficStaysOnHost: false }), choice }],
      "host-1",
      '["personal"]',
      false,
    );
    const details = h.save.mock.calls[h.save.mock.calls.length - 1]?.[1];
    expect(details).toMatchObject({ profile: { tlsMode: "require", disableTls: false } });
  });

  test("saves the SSH route with TLS off, tags and passwords only when confirmed", async () => {
    h.save.mockImplementation(async (scope: string, details: object) => ({ ...details, scope, id: "new", revision: 1 }));
    const outcome = await saveDiscovered([{ found: found(), choice }], "host-1", '["personal"]', true);
    const [scope, details, password, pickFile, clientKey] = h.save.mock.calls[0];
    expect(scope).toBe('["personal"]');
    expect(details).toMatchObject({
      id: "",
      name: "Shop DB",
      sshHost: "host-1",
      profile: { engine: "postgresql", host: "10.0.1.2", port: 5432, tlsMode: "disable", disableTls: true },
      meta: { environment: "staging", folder: "Shop", tags: ["docker", "coolify"], readOnly: false },
    });
    expect([password, pickFile, clientKey]).toEqual([{ mode: "set", value: "pw" }, false, { mode: "forget" }]);
    expect(outcome.savedIds).toEqual(["abcdef012345"]);

    await saveDiscovered([{ found: found(), choice }], "host-1", '["personal"]', false);
    expect(h.save.mock.calls[1][2]).toEqual({ mode: "forget" });
  });

  test("skips unsupported containers, never sends empty passwords and collects failures", async () => {
    h.save.mockRejectedValueOnce(new Error("vault locked"));
    const outcome = await saveDiscovered(
      [
        { found: found({ password: "" }), choice },
        { found: found({ engine: null, unsupported: "redis" }), choice },
      ],
      "host-1",
      '["personal"]',
      true,
    );
    expect(h.save).toHaveBeenCalledOnce();
    expect(h.save.mock.calls[0][2]).toEqual({ mode: "forget" });
    expect(outcome).toEqual({ saved: [], savedIds: [], failed: [{ name: "Shop DB", error: "vault locked" }] });
  });
});
