import { afterEach, describe, expect, test, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import type { AppTheme } from "@/themes/types";
import { BUILT_IN_THEMES } from "@/themes/presets";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { usePolicyStore } from "@/stores/policyStore";
import {
  subscribeTerminalCursor,
  applyTerminalTheme,
  clampTerminalLineHeight,
  loadTerminalFont,
  DEFAULT_TERMINAL_LINE_HEIGHT,
  MAX_TERMINAL_LINE_HEIGHT,
} from "./terminalTheme";

function fakeTerminal() {
  let fits = 0;
  const term = { options: {} as Terminal["options"] } as Terminal;
  return { term, fit: { fit: () => { fits += 1; } }, fits: () => fits };
}

function themeWith(lineHeight: number | undefined): AppTheme {
  return { ...BUILT_IN_THEMES[0], terminalLineHeight: lineHeight };
}

describe("clampTerminalLineHeight", () => {
  test("un thème sans hauteur de ligne retombe sur la valeur par défaut", () => {
    expect(clampTerminalLineHeight(undefined)).toBe(DEFAULT_TERMINAL_LINE_HEIGHT);
    expect(clampTerminalLineHeight(null)).toBe(DEFAULT_TERMINAL_LINE_HEIGHT);
  });

  // Le champ du créateur de thème produit 0 ou NaN pendant la saisie ; xterm en
  // ferait des lignes de hauteur nulle.
  test("0 et NaN ne franchissent pas le garde-fou", () => {
    expect(clampTerminalLineHeight(0)).toBe(DEFAULT_TERMINAL_LINE_HEIGHT);
    expect(clampTerminalLineHeight(Number.NaN)).toBe(DEFAULT_TERMINAL_LINE_HEIGHT);
  });

  test("borne les valeurs hors plage et laisse passer les valeurs valides", () => {
    expect(clampTerminalLineHeight(-3)).toBe(DEFAULT_TERMINAL_LINE_HEIGHT);
    expect(clampTerminalLineHeight(9)).toBe(MAX_TERMINAL_LINE_HEIGHT);
    expect(clampTerminalLineHeight(1.4)).toBe(1.4);
  });
});

describe("applyTerminalTheme", () => {
  test("écrit une hauteur de ligne bornée, pas la valeur brute du thème", () => {
    const { term, fit } = fakeTerminal();
    applyTerminalTheme(term, fit as never, themeWith(0));
    expect(term.options.lineHeight).toBe(DEFAULT_TERMINAL_LINE_HEIGHT);
  });

  test("ne refit que lorsque les métriques de cellule changent", () => {
    const { term, fit, fits } = fakeTerminal();
    applyTerminalTheme(term, fit as never, themeWith(1.4));
    expect(fits()).toBe(1);
    applyTerminalTheme(term, fit as never, themeWith(1.4));
    expect(fits()).toBe(1);
    applyTerminalTheme(term, fit as never, themeWith(1.8));
    expect(fits()).toBe(2);
    applyTerminalTheme(term, fit as never, { ...themeWith(1.8), terminalFontFamily: "'JetBrains Mono', monospace" });
    expect(fits()).toBe(3);
  });
});

describe("loadTerminalFont", () => {
  test("requests only unloaded regular and bold faces and invokes onLoaded when faces load", async () => {
    const load = vi.fn(async () => [{} as FontFace]);
    const check = vi.fn((spec: string) => spec.startsWith("bold "));
    const onLoaded = vi.fn();
    const doc = { fonts: { load, check } } as unknown as Document;
    loadTerminalFont(doc, "'JetBrains Mono', monospace", 14, onLoaded);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("14px 'JetBrains Mono', monospace");
    await vi.waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));
  });
});

describe("subscribeTerminalCursor", () => {
  afterEach(() => usePolicyStore.setState({ machine: { policy: {}, defaults: {} } }));

  test("cursor style lock reaches a live terminal", () => {
    const { term } = fakeTerminal();
    useTerminalSettingsStore.setState({ cursorStyle: "bar" });
    const stop = subscribeTerminalCursor(() => term);
    usePolicyStore.setState({
      machine: { policy: { "appSettings.terminal.cursorStyle": "block" }, defaults: {} },
      server: { policy: {}, defaults: {} },
    });
    expect(term.options.cursorStyle).toBe("block");
    stop();
  });
});
