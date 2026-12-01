// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { invoke } from "@/lib/invoke";
import { themesHandler } from "@/services/user-data/handlers/themes";
import { usePluginStore } from "@/stores/pluginStore";
import { useThemeStore } from "@/stores/themeStore";
import { useThemeAutomation } from "./useThemeAutomation";
import { applyThemeToDom, useApplyTheme } from "./useApplyTheme";
import { BUILT_IN_THEMES } from "@/themes/presets";
import type { AppTheme } from "@/themes/types";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

const themeWith = (accent: string): AppTheme => ({
  ...BUILT_IN_THEMES[0],
  ui: { ...BUILT_IN_THEMES[0].ui, accent },
});

describe("--t-on-accent", () => {
  it("is black on a light accent", () => {
    applyThemeToDom(themeWith("#fde68a"));
    expect(document.documentElement.style.getPropertyValue("--t-on-accent")).toBe("#000000");
  });

  it("is white on a dark accent", () => {
    applyThemeToDom(themeWith("#4338ca"));
    expect(document.documentElement.style.getPropertyValue("--t-on-accent")).toBe("#ffffff");
  });

  it("is black on the default voltius accent (luminance 0.478 — below appearanceFromColor's 0.5 threshold but above the 0.179 black/white crossover)", () => {
    applyThemeToDom(BUILT_IN_THEMES[0]);
    expect(document.documentElement.style.getPropertyValue("--t-on-accent")).toBe("#000000");
  });
});

describe("--t-mcp", () => {
  const withBase = (bgBase: string): AppTheme => ({
    ...BUILT_IN_THEMES[0],
    ui: { ...BUILT_IN_THEMES[0].ui, bgBase },
  });

  it("is the light-theme violet on a light background", () => {
    applyThemeToDom(withBase("#ffffff"));
    expect(document.documentElement.style.getPropertyValue("--t-mcp")).toBe("#7c3aed");
  });

  it("is the dark-theme violet on a dark background", () => {
    applyThemeToDom(withBase("#0b0d12"));
    expect(document.documentElement.style.getPropertyValue("--t-mcp")).toBe("#a78bfa");
  });
});

describe("restored plugin themes", () => {
  const fallback = BUILT_IN_THEMES[0];
  const pluginTheme = (id: string, background: string) => ({
    ...fallback, id,
    ui: { ...fallback.ui, bgBase: background },
    terminal: { ...fallback.terminal, background },
  });
  const latte = pluginTheme("latte-dawn", "#eff1f5");
  const mocha = pluginTheme("mocha-dusk", "#1e1e2e");
  const settings = {
    mode: "system",
    activeThemeId: mocha.id,
    lightThemeId: latte.id,
    darkThemeId: mocha.id,
    customThemes: [],
  };

  afterEach(() => {
    cleanup();
    useThemeStore.setState(useThemeStore.getInitialState());
    usePluginStore.setState(usePluginStore.getInitialState());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(["sync", "disk"])("applies the system theme when the plugin loads after %s", async (source) => {
    const scheme = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => scheme);
    const dispatch = vi.spyOn(window, "dispatchEvent");
    renderHook(() => {
      useApplyTheme();
      useThemeAutomation();
    });

    await act(async () => {
      if (source === "sync") {
        await themesHandler.import(settings);
      } else {
        vi.mocked(invoke).mockResolvedValueOnce(JSON.stringify(settings));
        await useThemeStore.getState().loadFromDisk();
      }
    });

    const background = () => document.documentElement.style.getPropertyValue("--t-bg-base");
    expect(useThemeStore.getState().getEffectiveThemeId()).toBe(latte.id);
    expect(background()).toBe(fallback.ui.bgBase);

    act(() => {
      usePluginStore.getState().registerPluginTheme(mocha);
      usePluginStore.getState().registerPluginTheme(latte);
    });
    expect(background()).toBe(latte.ui.bgBase);
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ type: "theme-preview", detail: latte }));

    act(() => {
      scheme.matches = true;
      scheme.dispatchEvent(new Event("change"));
    });
    expect(background()).toBe(mocha.ui.bgBase);
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ type: "theme-preview", detail: mocha }));
  });
});
