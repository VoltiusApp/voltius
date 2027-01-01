// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { appSettingsHandler } from "./appSettings";
import { useHostCommandSettingsStore, MAX_GLOBAL_PRE_COMMAND } from "@/stores/hostCommandSettingsStore";

describe("appSettings handler — preCommand", () => {
  beforeEach(() => {
    useHostCommandSettingsStore.setState({ globalPreCommand: "" });
  });

  it("exports and imports the global pre-command", async () => {
    useHostCommandSettingsStore.setState({ globalPreCommand: "cd /apps" });
    const data = appSettingsHandler.export() as { preCommand?: string };
    expect(data.preCommand).toBe("cd /apps");

    useHostCommandSettingsStore.setState({ globalPreCommand: "" });
    await appSettingsHandler.import(data);
    expect(useHostCommandSettingsStore.getState().globalPreCommand).toBe("cd /apps");
  });

  it("ignores a value that is not a string", async () => {
    useHostCommandSettingsStore.setState({ globalPreCommand: "keep" });
    await appSettingsHandler.import({ preCommand: 42 });
    expect(useHostCommandSettingsStore.getState().globalPreCommand).toBe("keep");
  });

  it("caps a command longer than the field allows", async () => {
    await appSettingsHandler.import({ preCommand: "x".repeat(MAX_GLOBAL_PRE_COMMAND + 100) });
    expect(useHostCommandSettingsStore.getState().globalPreCommand).toHaveLength(MAX_GLOBAL_PRE_COMMAND);
  });
});
