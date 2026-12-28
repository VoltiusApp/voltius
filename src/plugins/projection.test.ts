// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Connection } from "@/types";

const alias = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("@/stores/sshConfigStore", () => ({ managedAliasOf: () => alias.value }));

import { DEFAULT_GLOBAL_PROXY, useConnectivitySettingsStore, type GlobalProxyMode } from "@/stores/connectivitySettingsStore";
import { usePolicyStore } from "@/stores/policyStore";
import { hasCustomRoute, pluginConnectionView, toPluginSession } from "./projection";

const connection = (over: Partial<Connection> = {}): Connection => ({
  id: "c1", name: "prod", host: "example.com", port: 22, username: "alice", auth_type: "password",
  tags: [], created_at: "", last_used_at: null, vault_id: "v1", updated_at: "", clocks: {}, ...over,
});

const setGlobalProxy = (mode: GlobalProxyMode) => useConnectivitySettingsStore.setState({ proxy: { mode, host: "proxy.example" } });

afterEach(() => {
  useConnectivitySettingsStore.setState({ proxy: DEFAULT_GLOBAL_PROXY });
  usePolicyStore.setState(usePolicyStore.getInitialState());
});

describe("projection", () => {
  test("hasCustomRoute catches jump hosts and non-direct proxies", () => {
    expect(hasCustomRoute(connection())).toBe(false);
    expect(hasCustomRoute(connection({ jump_hosts: [{ id: "j", connection_id: "c2", host: "h", port: 22 }] }))).toBe(true);
    expect(hasCustomRoute(connection({ proxy: { mode: "socks5", host: "127.0.0.1", port: 1080 } }))).toBe(true);
    expect(hasCustomRoute(connection({ proxy: { mode: "direct", command: "ssh -W %h:%p b" } }))).toBe(true);
    // Voltius refuses to connect with a blank command, so it is no direct route either.
    expect(hasCustomRoute(connection({ proxy: { mode: "direct", command: " " } }))).toBe(true);
  });

  test("hasCustomRoute follows the global proxy unless the host has its own", () => {
    for (const mode of ["system", "socks5", "http", "https"] as const) {
      setGlobalProxy(mode);
      expect(hasCustomRoute(connection())).toBe(true);
      expect(hasCustomRoute(connection({ proxy: { mode: "direct" } }))).toBe(false);
    }
  });

  test("hasCustomRoute leaves out hosts that never use the proxy setting", () => {
    setGlobalProxy("http");
    for (const connection_type of ["ftp", "web", "serial", "local"] as const) {
      expect(hasCustomRoute(connection({ connection_type }))).toBe(false);
    }
    expect(hasCustomRoute(connection({ connection_type: "database" }))).toBe(true);
  });

  test("hasCustomRoute ignores a host's own proxy while a policy enforces the global one", () => {
    const enforce = (mode: GlobalProxyMode) =>
      usePolicyStore.setState({ machine: { policy: { "appSettings.proxy": { mode, host: "proxy.example" } }, defaults: {} } });
    enforce("http");
    expect(hasCustomRoute(connection({ proxy: { mode: "direct" } }))).toBe(true);
    enforce("none");
    expect(hasCustomRoute(connection({ proxy: { mode: "direct", command: "ssh -W %h:%p b" } }))).toBe(false);
    expect(hasCustomRoute(connection({ proxy: { mode: "socks5", host: "127.0.0.1", port: 1080 } }))).toBe(false);
  });

  test("pluginConnectionView adds the ssh-config alias and route flag", () => {
    alias.value = "prod-alias";
    const view = pluginConnectionView(connection({ proxy: { mode: "http", host: "p", port: 8080 } }));
    expect(view.sshConfigAlias).toBe("prod-alias");
    expect(view.customRoute).toBe(true);
    alias.value = undefined;
    expect(pluginConnectionView(connection()).sshConfigAlias).toBeUndefined();
  });

  test("toPluginSession exposes the session fields plugins rely on", () => {
    expect(toPluginSession({
      id: "s1", connectionId: "c1", connectionName: "prod", status: "connected", type: "ssh",
      localShell: "/bin/zsh", title: "deploy", locked: true,
    })).toEqual({
      id: "s1", connectionId: "c1", connectionName: "prod", status: "connected", type: "ssh",
      localShell: "/bin/zsh", title: "deploy", locked: true,
    });
  });
});
