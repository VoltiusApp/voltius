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
vi.mock("@/stores/notificationStore", () => ({ APP_SOURCE: "app", useNotificationStore: { getState: () => ({ addToast: vi.fn() }) } }));
const connect = vi.hoisted(() => vi.fn(async () => "s1"));
vi.mock("@/stores/sessionStore", () => ({ useSessionStore: { getState: () => ({ connect }) } }));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: { getState: () => ({ connections: [{ id: "known" }], teamConnections: { t1: [{ id: "team-host" }] } }) },
}));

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
  it("opens a host saved on this device, personal or team", async () => {
    await openHostFromLink("known");
    await openHostFromLink("team-host");
    expect(connect.mock.calls).toEqual([["known"], ["team-host"]]);
  });

  it("opens nothing for an id this device doesn't have", async () => {
    await openHostFromLink("forged");
    expect(connect).not.toHaveBeenCalled();
  });
});
