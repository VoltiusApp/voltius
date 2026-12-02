import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseQuickConnect } from "@/services/quickConnect";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined) }));
vi.mock("@/lib/invoke", () => ({ invoke }));
const listeners = vi.hoisted(() => new Map<string, (e: { payload: string }) => void>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: string }) => void) => {
    listeners.set(name, cb);
    return () => listeners.delete(name);
  }),
}));
const openOmniWith = vi.hoisted(() => vi.fn());
vi.mock("@/stores/uiStore", () => ({ useUIStore: { getState: () => ({ openOmniWith }) } }));
const lock = vi.hoisted(() => {
  const subs = new Set<() => void>();
  let kind: string | null = null;
  return {
    subs,
    get kind() { return kind; },
    set(next: string | null) { kind = next; subs.forEach((fn) => fn()); },
  };
});
vi.mock("@/stores/appLockStore", () => ({
  useAppLockStore: {
    getState: () => ({ kind: lock.kind }),
    subscribe: (fn: () => void) => { lock.subs.add(fn); return () => lock.subs.delete(fn); },
  },
}));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));
const launchHost = vi.hoisted(() => vi.fn());
vi.mock("@/services/launch", () => ({ launchHost }));
const requestHostConnect = vi.hoisted(() => vi.fn());
vi.mock("@/services/launcherShortcuts", () => ({ requestHostConnect }));
vi.mock("@/hooks/usePendingHostOpen", () => ({ usePendingHostOpen: vi.fn() }));

import { openHostFromLink, sshUrlToQuickConnect, startSshLinks } from "./hostLinks";

beforeEach(() => {
  invoke.mockReset();
  openOmniWith.mockClear();
  launchHost.mockClear();
  lock.set(null);
});

describe("sshUrlToQuickConnect", () => {
  it.each([
    ["ssh://root@nas:2222", { user: "root", host: "nas", port: 2222 }],
    ["ssh://nas", { user: "root", host: "nas", port: 22 }],
    ["ssh://nas.local", { user: "root", host: "nas.local", port: 22 }],
    ["SSH://deploy@10.0.0.5/", { user: "deploy", host: "10.0.0.5", port: 22 }],
    ["ssh://u@[::1]:22", { user: "u", host: "::1", port: 22 }],
    ["ssh://u;fingerprint=ssh-ed25519-AAAA@host", { user: "u", host: "host", port: 22 }],
    ["ssh://COM3", { user: "root", host: "COM3", port: 22 }],
    ["ssh://local", { user: "root", host: "local", port: 22 }],
  ])("%s opens an ssh quick connect to %o", (url, target) => {
    const text = sshUrlToQuickConnect(url);
    expect(text).not.toBeNull();
    expect(parseQuickConnect(text!)).toEqual({ kind: "ssh", ...target });
  });

  it("never carries a password from a link", () => {
    expect(sshUrlToQuickConnect("ssh://root:hunter2@nas")).toBe("ssh root@nas");
  });

  it.each([
    "https://nas",
    "voltius://connect?host=a",
    "ssh://",
    "ssh://us%20er@nas",
    "ssh://-oProxyCommand=x@nas",
    "ssh://-l@nas",
    "ssh://u@-oProxyCommand",
    "ssh://-v",
    "not a url",
  ])("refuses %s", (url) => {
    expect(sshUrlToQuickConnect(url)).toBeNull();
  });
});

describe("startSshLinks", () => {
  it("fills the quick-connect prompt from the launch link and from later ones, never connecting", async () => {
    invoke.mockResolvedValueOnce("ssh://root@nas:2222");
    const stop = startSshLinks();
    await vi.waitFor(() => expect(openOmniWith).toHaveBeenCalledWith("ssh root@nas:2222"));
    listeners.get("ssh-link")!({ payload: "ssh://db" });
    expect(openOmniWith).toHaveBeenLastCalledWith("ssh db");
    listeners.get("ssh-link")!({ payload: "ssh://bad host" });
    expect(openOmniWith).toHaveBeenCalledTimes(2);
    expect(launchHost).not.toHaveBeenCalled();
    stop();
  });

  it("holds a link while the app is locked and opens only the latest after unlock", async () => {
    invoke.mockResolvedValueOnce(null);
    const stop = startSshLinks();
    await vi.waitFor(() => expect(listeners.has("ssh-link")).toBe(true));
    lock.set("screen");
    listeners.get("ssh-link")!({ payload: "ssh://first" });
    listeners.get("ssh-link")!({ payload: "ssh://second" });
    expect(openOmniWith).not.toHaveBeenCalled();
    lock.set(null);
    expect(openOmniWith).toHaveBeenCalledTimes(1);
    expect(openOmniWith).toHaveBeenCalledWith("ssh second");
    expect(lock.subs.size).toBe(0);
    stop();
  });
});

describe("openHostFromLink", () => {
  beforeEach(() => {
    requestHostConnect.mockClear();
    appToast.mockClear();
  });

  it("queues a host whose link carries this device's proof", async () => {
    invoke.mockResolvedValueOnce(true);
    await openHostFromLink("known", "a".repeat(64));
    expect(invoke).toHaveBeenCalledWith("host_link_verify", { hostId: "known", proof: "a".repeat(64) });
    expect(requestHostConnect).toHaveBeenCalledWith("known");
  });

  it("ignores a link without a proof silently, as desktop always did", async () => {
    await openHostFromLink("known", undefined);
    expect(invoke).not.toHaveBeenCalled();
    expect(requestHostConnect).not.toHaveBeenCalled();
    expect(appToast).not.toHaveBeenCalled();
  });

  it("opens nothing for a link whose proof doesn't check out, whatever host it names", async () => {
    invoke.mockResolvedValueOnce(false);
    await openHostFromLink("known", "b".repeat(64));
    invoke.mockRejectedValueOnce(new Error("backend down"));
    await openHostFromLink("known", "c".repeat(64));
    expect(requestHostConnect).not.toHaveBeenCalled();
    expect(launchHost).not.toHaveBeenCalled();
    expect(appToast).toHaveBeenCalledTimes(2);
  });
});
