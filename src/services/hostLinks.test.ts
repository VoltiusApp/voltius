import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("@/stores/uiStore", () => ({ useUIStore: { getState: () => ({ openOmniWith, setActiveNav: vi.fn() }) } }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));
const connect = vi.hoisted(() => vi.fn(async () => "s1"));
vi.mock("@/stores/sessionStore", () => ({ useSessionStore: { getState: () => ({ connect }) } }));
const requestHostConnect = vi.hoisted(() => vi.fn());
vi.mock("@/services/launcherShortcuts", () => ({ requestHostConnect }));
vi.mock("@/hooks/usePendingHostOpen", () => ({ usePendingHostOpen: vi.fn() }));

import { openHostFromLink, sshUrlToQuickConnect, startSshLinks } from "./hostLinks";

beforeEach(() => {
  invoke.mockReset();
  openOmniWith.mockClear();
  connect.mockClear();
});

describe("sshUrlToQuickConnect", () => {
  it.each([
    ["ssh://root@nas:2222", "root@nas:2222"],
    ["ssh://nas.local", "nas.local"],
    ["SSH://deploy@10.0.0.5/", "deploy@10.0.0.5"],
    ["ssh://u@[::1]:22", "u@[::1]:22"],
    ["ssh://u;fingerprint=ssh-ed25519-AAAA@host", "u@host"],
  ])("%s fills %s", (url, text) => {
    expect(sshUrlToQuickConnect(url)).toBe(text);
  });

  it("never carries a password from a link", () => {
    expect(sshUrlToQuickConnect("ssh://root:hunter2@nas")).toBe("root@nas");
  });

  it.each(["https://nas", "voltius://connect?host=a", "ssh://", "ssh://us%20er@nas", "ssh://-oProxyCommand=x@nas", "ssh://-l@nas", "not a url"])("refuses %s", (url) => {
    expect(sshUrlToQuickConnect(url)).toBeNull();
  });
});

describe("startSshLinks", () => {
  it("fills the quick-connect prompt from the launch link and from later ones, never connecting", async () => {
    invoke.mockResolvedValueOnce("ssh://root@nas:2222");
    const stop = startSshLinks();
    await vi.waitFor(() => expect(openOmniWith).toHaveBeenCalledWith("root@nas:2222"));
    listeners.get("ssh-link")!({ payload: "ssh://db" });
    expect(openOmniWith).toHaveBeenLastCalledWith("db");
    listeners.get("ssh-link")!({ payload: "ssh://bad host" });
    expect(openOmniWith).toHaveBeenCalledTimes(2);
    expect(connect).not.toHaveBeenCalled();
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

  it("opens nothing for a link without a valid proof, whatever host it names", async () => {
    invoke.mockResolvedValueOnce(false);
    await openHostFromLink("known", "b".repeat(64));
    await openHostFromLink("known", undefined);
    invoke.mockRejectedValueOnce(new Error("backend down"));
    await openHostFromLink("known", "c".repeat(64));
    expect(requestHostConnect).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(appToast).toHaveBeenCalledTimes(3);
  });
});
