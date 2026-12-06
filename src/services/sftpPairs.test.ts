import { expect, test } from "vitest";
import type { HostChoice } from "@/components/shared/HostPickerPanel";
import type { MyDevice } from "@/services/myDevices";
import type { Connection } from "@/types";
import {
  endpointOf, hostRefOf, namesTeamHost, pairHosts, parsePairsSection, resolveHost, sameEndpoint, savedOnOtherOs, savedPairs,
  type PairBody,
} from "./sftpPairs";

const T1 = "2026-11-01T00:00:00.000Z";
const T2 = "2026-11-02T00:00:00.000Z";

const dev: PairBody = {
  name: "dev to deploy",
  left: { kind: "remote", connectionId: "c-dev", path: "/srv/app" },
  right: { kind: "remote", connectionId: "c-deploy", path: "/opt/app" },
};
const connection = (id: string) => ({ id, name: id }) as Connection;
const device = { deviceId: "d1", name: "Desktop" } as MyDevice;

test("a saved pair survives parsing with nothing but its own fields", () => {
  const section = parsePairsSection({ p1: { ...dev, updatedAt: T1, colour: "red", left: { ...dev.left, secret: "x" } } });
  expect(section).toEqual({ p1: { ...dev, updatedAt: T1 } });
});

test("every kind of host is kept, a WSL distro included", () => {
  const section = parsePairsSection({
    p1: { name: "wsl", left: { kind: "local", wslDistro: "Ubuntu", path: "/home/u" }, right: { kind: "device", deviceId: "d1", path: "/" }, updatedAt: T1 },
    p2: { name: "local", left: { kind: "local", path: "C:\\Users\\u" }, right: dev.right, updatedAt: T1 },
  });
  expect(section.p1.left).toEqual({ kind: "local", wslDistro: "Ubuntu", path: "/home/u" });
  expect(section.p1.right).toEqual({ kind: "device", deviceId: "d1", path: "/" });
  expect(section.p2.left).toEqual({ kind: "local", path: "C:\\Users\\u" });
});

test("a row that is not a pair is dropped", () => {
  expect(parsePairsSection({
    noClock: dev,
    noName: { ...dev, name: "", updatedAt: T1 },
    oneSide: { name: "x", left: dev.left, updatedAt: T1 },
    futureHost: { ...dev, right: { kind: "s3", bucket: "b", path: "/" }, updatedAt: T1 },
    noPath: { ...dev, right: { kind: "remote", connectionId: "c" }, updatedAt: T1 },
    text: "pair",
  })).toEqual({});
  expect(parsePairsSection(null)).toEqual({});
});

test("a deleted pair keeps its clocks and nothing of where it pointed", () => {
  expect(parsePairsSection({ p1: { ...dev, updatedAt: T1, deletedAt: T2 } })).toEqual({ p1: { updatedAt: T1, deletedAt: T2 } });
  expect(parsePairsSection({ p1: { updatedAt: T1, deletedAt: T2 } })).toEqual({ p1: { updatedAt: T1, deletedAt: T2 } });
});

test("a pair edited after its deletion is live again", () => {
  const section = parsePairsSection({ p1: { ...dev, updatedAt: T2, deletedAt: T1 } });
  expect(savedPairs(section)).toEqual([{ id: "p1", ...dev }]);
});

test("the list holds the live pairs by name", () => {
  const section = parsePairsSection({
    b: { ...dev, name: "staging", updatedAt: T1 },
    a: { ...dev, name: "Alt-AI", updatedAt: T1 },
    gone: { updatedAt: T1, deletedAt: T2 },
  });
  expect(savedPairs(section).map((p) => p.name)).toEqual(["Alt-AI", "staging"]);
});

test("a shown host and the endpoint saved from it are the same place", () => {
  const remote = { kind: "remote", connection: connection("c-dev") } as HostChoice;
  expect(hostRefOf(remote)).toEqual({ kind: "remote", connectionId: "c-dev" });
  expect(hostRefOf({ kind: "device", device })).toEqual({ kind: "device", deviceId: "d1" });
  expect(hostRefOf({ kind: "local" })).toEqual({ kind: "local" });
  expect(hostRefOf({ kind: "local", wslDistro: "Ubuntu" })).toEqual({ kind: "local", wslDistro: "Ubuntu" });

  expect(sameEndpoint({ ...hostRefOf(remote), path: "/srv/app" }, dev.left)).toBe(true);
  expect(sameEndpoint({ ...hostRefOf(remote), path: "/srv" }, dev.left)).toBe(false);
  expect(sameEndpoint({ kind: "local", path: "/srv/app" }, dev.left)).toBe(false);
  expect(sameEndpoint({ kind: "local", path: "/" }, { kind: "local", wslDistro: "Ubuntu", path: "/" })).toBe(false);
});

test("an endpoint resolves to a host this device has, or to nothing", () => {
  const sources = { connections: [connection("c-dev")], devices: [device], wslDistros: ["Ubuntu"], os: "windows" };
  expect(resolveHost(dev.left, sources)).toEqual({ kind: "remote", connection: connection("c-dev") });
  expect(resolveHost(dev.right, sources)).toBeNull();
  expect(resolveHost({ kind: "device", deviceId: "d1" }, sources)).toEqual({ kind: "device", device });
  expect(resolveHost({ kind: "device", deviceId: "other" }, sources)).toBeNull();
  expect(resolveHost({ kind: "local", wslDistro: "Ubuntu" }, sources)).toEqual({ kind: "local", wslDistro: "Ubuntu" });
  expect(resolveHost({ kind: "local", wslDistro: "Debian" }, sources)).toBeNull();
  expect(resolveHost({ kind: "local" }, { ...sources, wslDistros: [] })).toEqual({ kind: "local" });
});

test("a pair names a team host when either side is one", () => {
  const isTeam = (id: string) => id === "c-deploy";
  expect(namesTeamHost(dev, isTeam)).toBe(true);
  expect(namesTeamHost({ left: dev.left, right: { kind: "local", path: "/" } }, isTeam)).toBe(false);
});

test("a local folder records the OS it was saved on, and keeps it through sync", () => {
  expect(endpointOf({ kind: "local" }, "C:\\Users\\u", "windows")).toEqual({ kind: "local", path: "C:\\Users\\u", os: "windows" });
  expect(endpointOf({ kind: "local" }, "/home/u", null)).toEqual({ kind: "local", path: "/home/u" });
  expect(endpointOf({ kind: "local", wslDistro: "Ubuntu" }, "/home/u", "windows")).toEqual({ kind: "local", wslDistro: "Ubuntu", path: "/home/u" });
  expect(endpointOf({ kind: "device", device }, "/srv", "linux")).toEqual({ kind: "device", deviceId: "d1", path: "/srv" });

  const section = parsePairsSection({
    p1: { name: "n", left: { kind: "local", path: "/Users/u", os: "macos" }, right: { ...dev.right, os: "linux" }, updatedAt: T1 },
  });
  expect(section.p1.left).toEqual({ kind: "local", path: "/Users/u", os: "macos" });
  expect(section.p1.right).toEqual(dev.right);
  expect(sameEndpoint({ kind: "local", path: "/Users/u" }, section.p1.left!)).toBe(true);
});

test("a local folder from the other side of Windows and POSIX is told apart, by its OS or else its path", () => {
  const local = (path: string, os?: string) => ({ kind: "local" as const, path, ...(os ? { os } : {}) });
  expect(savedOnOtherOs(local("C:\\Users\\u"), "linux")).toBe(true);
  expect(savedOnOtherOs(local("\\\\nas\\share"), "macos")).toBe(true);
  expect(savedOnOtherOs(local("/home/u"), "windows")).toBe(true);
  expect(savedOnOtherOs(local("/Users/u"), "linux")).toBe(false);
  expect(savedOnOtherOs(local("D:/data"), "windows")).toBe(false);
  expect(savedOnOtherOs(local("/data", "windows"), "windows")).toBe(false);
  expect(savedOnOtherOs(local("/data", "windows"), "linux")).toBe(true);
  expect(savedOnOtherOs(local("C:\\x"), null)).toBe(false);
  expect(savedOnOtherOs(local("C:\\x"), "unknown")).toBe(false);
  expect(savedOnOtherOs(local("relative"), "linux")).toBe(false);
  expect(savedOnOtherOs({ kind: "local", wslDistro: "Ubuntu", path: "/home/u" }, "windows")).toBe(false);
  expect(savedOnOtherOs({ kind: "remote", connectionId: "c", path: "C:\\x" }, "linux")).toBe(false);
});

test("a pair is opened with its hosts, or says why it cannot be", () => {
  const sources = { connections: [connection("c-dev"), connection("c-deploy")], devices: [], wslDistros: [], os: "linux" };
  expect(pairHosts(dev, sources)).toEqual({ left: { kind: "remote", connection: connection("c-dev") }, right: { kind: "remote", connection: connection("c-deploy") } });
  expect(pairHosts({ ...dev, left: { kind: "local", path: "C:\\Users\\u" } }, sources)).toBe("otherOs");
  expect(pairHosts({ ...dev, left: { kind: "local", path: "/home/u" } }, sources)).toEqual({ left: { kind: "local" }, right: { kind: "remote", connection: connection("c-deploy") } });
  expect(pairHosts(dev, { ...sources, connections: [connection("c-dev")] })).toBe("hostUnavailable");
});
