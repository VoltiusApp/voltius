// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ os: "linux" }));
vi.mock("@/utils/platform", () => ({ getPlatformSync: () => platform.os }));

import { matchOmniInTerminal, matchShortcut, omniTerminalAlias, useShortcutStore } from "./shortcutStore";

const press = (key: string, mods: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key, ...mods });
const store = () => useShortcutStore.getState();

beforeEach(() => {
  platform.os = "linux";
  store().resetAll();
});

describe("Omni Search in a focused terminal", () => {
  it("leaves the default Ctrl+K and F1 to the shell, and keeps them elsewhere", () => {
    for (const e of [press("k", { ctrlKey: true }), press("F1")]) {
      expect(matchOmniInTerminal(e), e.key).toBe(false);
      expect(matchShortcut("omni", e), e.key).toBe(true);
    }
    expect(matchOmniInTerminal(press("P", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(omniTerminalAlias(store().shortcuts)).toMatchObject({ key: "P", ctrl: true, shift: true });
  });

  it("opens with a chord the user chose", () => {
    store().setKey("omni", "j", true, false, false);
    expect(matchOmniInTerminal(press("j", { ctrlKey: true }))).toBe(true);
    expect(matchOmniInTerminal(press("F1"))).toBe(false);
    expect(omniTerminalAlias(store().shortcuts)).toBeUndefined();
  });

  it("keeps Cmd+K on macOS", () => {
    platform.os = "macos";
    expect(matchOmniInTerminal(press("k", { metaKey: true }))).toBe(true);
    expect(matchOmniInTerminal(press("F1"))).toBe(false);
    expect(omniTerminalAlias(store().shortcuts)).toBeUndefined();
  });
});
