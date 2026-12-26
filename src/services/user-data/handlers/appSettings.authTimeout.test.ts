// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { appSettingsHandler } from "./appSettings";
import { useConnectivitySettingsStore } from "@/stores/connectivitySettingsStore";

describe("appSettings handler — authTimeoutSecs", () => {
  beforeEach(() => {
    useConnectivitySettingsStore.setState({ authTimeoutSecs: 30 });
  });

  it("exports and imports authTimeoutSecs", async () => {
    useConnectivitySettingsStore.setState({ authTimeoutSecs: 120 });
    const data = appSettingsHandler.export() as { authTimeoutSecs?: number };
    expect(data.authTimeoutSecs).toBe(120);
    useConnectivitySettingsStore.setState({ authTimeoutSecs: 30 });
    await appSettingsHandler.import(data);
    expect(useConnectivitySettingsStore.getState().authTimeoutSecs).toBe(120);
  });

  it("ignores values that are not whole seconds within range", async () => {
    for (const authTimeoutSecs of [1, 601, 45.5, "60"]) {
      await appSettingsHandler.import({ authTimeoutSecs });
      expect(useConnectivitySettingsStore.getState().authTimeoutSecs).toBe(30);
    }
  });
});
