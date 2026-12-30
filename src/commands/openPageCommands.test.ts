// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from "vitest";
import { commands } from "./core.commands";
import { PAGE_NAV_ITEMS } from "@/stores/navItems";
import { useUIStore } from "@/stores/uiStore";

const run = (id: string) => commands.find((c) => c.id === id)!.execute();

const PAGE_COMMANDS = [
  ["core:hosts", "hosts"],
  ["core:keychain", "keychain"],
  ["core:port-forwarding", "port-forwarding"],
  ["core:snippets", "snippets"],
  ["core:known-hosts", "known-hosts"],
  ["core:team-members", "members"],
  ["core:logs", "logs"],
] as const;

describe("commands that open a vault page", () => {
  beforeEach(() => useUIStore.setState({ activeNav: "terminal", homeView: true, sftpPanelOpen: true }));

  test("every page has one", () => {
    expect(PAGE_COMMANDS.map(([, nav]) => nav)).toEqual([...PAGE_NAV_ITEMS]);
  });

  test.each([
    ...PAGE_COMMANDS,
    ["core:new-host", "hosts"],
    ["core:new-key", "keychain"],
    ["core:new-identity", "keychain"],
  ] as const)("%s leaves Home and SFTP for %s", (id, nav) => {
    run(id);
    expect(useUIStore.getState()).toMatchObject({ activeNav: nav, homeView: false, sftpPanelOpen: false });
  });

  test("core:home shows Home", () => {
    useUIStore.setState({ homeView: false });
    run("core:home");
    expect(useUIStore.getState()).toMatchObject({ activeNav: "hosts", homeView: true, sftpPanelOpen: false });
  });

  test("the Vaults button's setActiveNav still returns to Home", () => {
    useUIStore.getState().setActiveNav("hosts");
    expect(useUIStore.getState().homeView).toBe(true);
  });
});
