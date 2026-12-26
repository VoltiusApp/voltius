// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from "vitest";
import { commands } from "./core.commands";
import { useUIStore } from "@/stores/uiStore";

const run = (id: string) => commands.find((c) => c.id === id)!.execute();

describe("commands that open a vault page", () => {
  beforeEach(() => useUIStore.setState({ activeNav: "hosts", homeView: true }));

  test.each([
    ["core:new-host", "hosts"],
    ["core:new-key", "keychain"],
    ["core:new-identity", "keychain"],
    ["core:port-forwarding", "port-forwarding"],
    ["core:team-members", "members"],
  ])("%s leaves Home for %s", (id, nav) => {
    run(id);
    expect(useUIStore.getState()).toMatchObject({ activeNav: nav, homeView: false });
  });

  test("the Vaults button's setActiveNav still returns to Home", () => {
    useUIStore.getState().setActiveNav("hosts");
    expect(useUIStore.getState().homeView).toBe(true);
  });
});
