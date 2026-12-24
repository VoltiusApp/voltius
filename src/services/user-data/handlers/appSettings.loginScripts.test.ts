// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { appSettingsHandler } from "./appSettings";
import { settingKey } from "../settingKeys";
import { useConnectivitySettingsStore } from "@/stores/connectivitySettingsStore";
import type { LoginScript } from "@/types";

const custom: LoginScript[] = [{ id: "1", expect: "\\$ ", send: "tmux -u attach || tmux -u" }];

describe("appSettings login scripts", () => {
  beforeEach(() => useConnectivitySettingsStore.setState({ loginScripts: [] }));

  it("is a synced (not device-scoped) setting", () => {
    expect(settingKey("appSettings.loginScripts")).toBeDefined();
    expect(settingKey("appSettings.loginScripts")?.deviceScoped).toBeFalsy();
  });

  it("round-trips the global login scripts", async () => {
    useConnectivitySettingsStore.setState({ loginScripts: custom });
    const exported = appSettingsHandler.export() as { loginScripts?: unknown };
    useConnectivitySettingsStore.setState({ loginScripts: [] });
    await appSettingsHandler.import(exported);
    expect(useConnectivitySettingsStore.getState().loginScripts).toEqual(custom);
  });

  it("rejects a list with malformed entries instead of dropping rows", async () => {
    useConnectivitySettingsStore.setState({ loginScripts: custom });
    await appSettingsHandler.import({
      loginScripts: [
        { id: "ok", expect: "", send: "uptime" },
        { id: "bad", expect: 1, send: "x" },
        null,
      ],
    });
    expect(useConnectivitySettingsStore.getState().loginScripts).toEqual(custom);
  });

  it("leaves the local list alone when the value is not a list", async () => {
    useConnectivitySettingsStore.setState({ loginScripts: custom });
    await appSettingsHandler.import({ loginScripts: "nope" });
    expect(useConnectivitySettingsStore.getState().loginScripts).toEqual(custom);
  });
});
