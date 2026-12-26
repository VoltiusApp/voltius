// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import type { Connection } from "@/types";

const alias = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("@/stores/sshConfigStore", () => ({ managedAliasOf: () => alias.value }));

import { hasCustomRoute, pluginConnectionView, toPluginSession } from "./projection";

const connection = (over: Partial<Connection> = {}): Connection => ({
  id: "c1", name: "prod", host: "example.com", port: 22, username: "alice", auth_type: "password",
  tags: [], created_at: "", last_used_at: null, vault_id: "v1", updated_at: "", clocks: {}, ...over,
});

describe("projection", () => {
  test("hasCustomRoute catches jump hosts and non-direct proxies", () => {
    expect(hasCustomRoute(connection())).toBe(false);
    expect(hasCustomRoute(connection({ jump_hosts: [{ id: "j", connection_id: "c2", host: "h", port: 22 }] }))).toBe(true);
    expect(hasCustomRoute(connection({ proxy: { mode: "socks5", host: "127.0.0.1", port: 1080 } }))).toBe(true);
    expect(hasCustomRoute(connection({ proxy: { mode: "direct", command: "ssh -W %h:%p b" } }))).toBe(true);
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
