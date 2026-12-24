// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Connection, TerminalSession } from "@/types";

const h = vi.hoisted(() => ({ connection: null as Connection | null, alias: undefined as string | undefined }));
vi.mock("@/stores/connectionStore", () => ({ findAnyConnection: () => h.connection ?? undefined }));
vi.mock("@/stores/sshConfigStore", () => ({ managedAliasOf: () => h.alias }));

import { sessionPluginMenuItems } from "./sessionMenu";
import { sessionMenuItems } from "@/utils/sessionMenuItems";
import { useUIContributionStore } from "@/stores/uiContributionStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useLayoutStore } from "@/stores/layoutStore";

const session: TerminalSession = { id: "s1", connectionId: "c1", connectionName: "prod", status: "connected", type: "ssh" };
const connection: Connection = {
  id: "c1", name: "prod", host: "example.com", port: 22, username: "alice", auth_type: "key",
  tags: [], created_at: "", last_used_at: null, vault_id: "v1", updated_at: "", clocks: {},
};

beforeEach(() => {
  h.connection = connection;
  h.alias = "prod-alias";
  useUIContributionStore.setState({ contributions: new Map(), statusBarContributions: new Map() });
  useLayoutStore.setState({ splitTabs: [], pinnedKeys: [] });
});

describe("session.contextMenu contributions", () => {
  test("passes session, enriched connection and active flag to plugins", () => {
    const seen: unknown[] = [];
    const off = useUIContributionStore.getState().registerContribution("p1", "session.contextMenu", (ctx) => {
      seen.push(ctx);
      return [{ label: "Open SFTP tab", icon: "lucide:folder-open", onClick: vi.fn(), disabledReason: "gone" }];
    });
    const items = sessionPluginMenuItems(session, true);
    expect(seen[0]).toMatchObject({
      session: { id: "s1", connectionId: "c1", connectionName: "prod", type: "ssh" },
      connection: { id: "c1", sshConfigAlias: "prod-alias", customRoute: false },
      active: true,
    });
    expect(items).toEqual([{ label: "Open SFTP tab", icon: "lucide:folder-open", onClick: expect.any(Function), disabledReason: "gone" }]);
    off();
    expect(sessionPluginMenuItems(session, true)).toEqual([]);
  });

  test("drops actions whose when() returns false or throws", () => {
    useUIContributionStore.getState().registerContribution("p1", "session.contextMenu", () => [
      { label: "hidden", onClick: vi.fn(), when: () => false },
      { label: "broken", onClick: vi.fn(), when: () => { throw new Error("boom"); } },
      { label: "shown", onClick: vi.fn(), when: (ctx) => (ctx as { session: { type: string } }).session.type === "ssh" },
    ]);
    expect(sessionPluginMenuItems(session, false).map((i) => i.label)).toEqual(["shown"]);
  });

  test("a plugin whose contribution factory throws cannot take down the menu", () => {
    useUIContributionStore.getState().registerContribution("bad", "session.contextMenu", () => {
      throw new Error("boom");
    });
    useUIContributionStore.getState().registerContribution("good", "session.contextMenu", () => [
      { label: "kept", onClick: vi.fn() },
    ]);
    expect(sessionPluginMenuItems(session, true).map((i) => i.label)).toEqual(["kept"]);
  });

  test("a null contribution entry is skipped instead of throwing on .when", () => {
    useUIContributionStore.getState().registerContribution("p1", "session.contextMenu", () => [
      null,
      { label: "kept", onClick: vi.fn() },
    ] as never);
    expect(sessionPluginMenuItems(session, true).map((i) => i.label)).toEqual(["kept"]);
  });

  test("resolves a plugin shortcut's current binding as the menu hint", () => {
    useShortcutStore.setState({
      pluginShortcuts: [{
        id: "p1:open-sftp", pluginId: "p1", pluginName: "p1", label: () => "Open SFTP", description: () => "",
        defaultAlias: { key: "", ctrl: false, shift: false, alt: false }, execute: vi.fn(),
      }],
      pluginBindings: { "p1:open-sftp": { key: "f", ctrl: true, shift: true, alt: false } },
    });
    const off = useUIContributionStore.getState().registerContribution("p1", "session.contextMenu", () => [
      { label: "Open SFTP tab", shortcutId: "p1:open-sftp", onClick: vi.fn() },
    ]);
    expect(sessionPluginMenuItems(session, true)[0].shortcut).toBe("Ctrl+Shift+F");
    off();
    useShortcutStore.setState({ pluginShortcuts: [], pluginBindings: {} });
  });

  test("sessionMenuItems places plugin entries before reconnect", () => {
    const items = sessionMenuItems({
      session,
      t: ((key: string) => key) as never,
      closeLabel: "close",
      onClose: vi.fn(),
      onRename: vi.fn(),
      pluginItems: [{ label: "Open SFTP tab", onClick: vi.fn() }],
    });
    expect(items.map((i) => i.label)).toEqual([
      "panes.header.rename", "panes.header.duplicate", "panes.header.duplicateSplit",
      "Open SFTP tab", "panes.header.reconnect", "layout.titleBar.lock.pinTab", "layout.titleBar.lock.lockTab", "close",
    ]);
  });
});
