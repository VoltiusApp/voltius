import { describe, expect, it } from "vitest";
import { describeRoute, tunnelTarget } from "./tunnelRoute";
import { formatRuleLabel, isSocketTarget, unixSocketPathProblem } from "./tunnelFormat";
import type { PortForwardingRule } from "@/types";

const input = { tunnelType: "local" as const, localPort: "2375", remotePort: "", bindHost: "127.0.0.1", remoteHost: "/var/run/docker.sock", targetHost: "" };
const where = { anyAddress: "any", sshTarget: "root@nas" };

describe("Unix socket targets", () => {
  it("a local tunnel to a path needs no remote port and reads like ssh -L port:/path", () => {
    expect(describeRoute(input, where)).toMatchObject({
      variant: "local",
      target: "/var/run/docker.sock",
      command: "ssh -L 2375:/var/run/docker.sock root@nas",
    });
  });

  it("an invalid socket path gives no route or command", () => {
    expect(describeRoute({ ...input, remoteHost: `/${"a".repeat(107)}` }, where)).toBeNull();
    expect(describeRoute({ ...input, remoteHost: "/tmp/a\tb" }, where)).toBeNull();
  });

  it("a host still needs its port", () => {
    expect(describeRoute({ ...input, remoteHost: "db" }, where)).toBeNull();
    expect(describeRoute({ ...input, remoteHost: "db", remotePort: "5432" }, where)?.target).toBe("db:5432");
  });

  it("labels show the path without a port", () => {
    expect(tunnelTarget("/run/podman/podman.sock", 0)).toBe("/run/podman/podman.sock");
    expect(tunnelTarget("db", 5432)).toBe("db:5432");
    const rule = { tunnel_type: "local", local_port: 2375, remote_port: 0, remote_host: "/var/run/docker.sock", bind_host: "127.0.0.1", target_host: "127.0.0.1" } as PortForwardingRule;
    expect(formatRuleLabel(rule)).toContain("→ /var/run/docker.sock");
    expect(formatRuleLabel(rule)).not.toContain(":0");
  });
});

describe("unixSocketPathProblem", () => {
  it("names what the backend would refuse", () => {
    expect(unixSocketPathProblem("/var/run/docker.sock")).toBeNull();
    expect(unixSocketPathProblem(`/${"a".repeat(107)}`)).toBe("length");
    expect(unixSocketPathProblem("/tmp/a\nb")).toBe("control");
    expect(unixSocketPathProblem("/tmp/a\u0085b")).toBe("control");
    expect(unixSocketPathProblem("/tmp/a\u007fb")).toBe("control");
  });
});

describe("isSocketTarget", () => {
  it("is a local tunnel to an absolute path only", () => {
    expect(isSocketTarget("local", " /var/run/docker.sock")).toBe(true);
    expect(isSocketTarget("local", "db")).toBe(false);
    expect(isSocketTarget("remote", "/var/run/docker.sock")).toBe(false);
    expect(isSocketTarget("dynamic", "/var/run/docker.sock")).toBe(false);
  });
});
