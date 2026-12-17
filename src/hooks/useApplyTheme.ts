import { useEffect } from "react";
import { useThemeStore } from "@/stores/themeStore";
import { usePluginStore } from "@/stores/pluginStore";
import { useUIStore } from "@/stores/uiStore";
import type { AppTheme } from "@/themes/types";
import { terminalFontStack, withFlagEmojiFallback } from "@/utils/fontStack";
import { loadTerminalFont } from "@/utils/terminalTheme";
import { appearanceFromColor, luminanceFromHex, prefersDarkForeground } from "@/utils/appearance";
import { syncSystemBars } from "@/services/androidSystemBars";
import { useSystemColorsStore } from "@/services/androidSystemColors";

export function applyThemeToDom(theme: AppTheme) {
  const root = document.documentElement;
  const ui = theme.ui;
  root.style.setProperty("--t-bg-terminal", ui.bgTerminal);
  root.style.setProperty("--t-bg-status-bar", ui.bgStatusBar);
  root.style.setProperty("--t-bg-base", ui.bgBase);
  root.style.setProperty("--t-bg-toolbar", ui.bgToolbar);
  root.style.setProperty("--t-bg-card", ui.bgCard);
  root.style.setProperty("--t-bg-card-hover", ui.bgCardHover);
  root.style.setProperty("--t-bg-card-avatar", ui.bgCardAvatar);
  root.style.setProperty("--t-bg-input", ui.bgInput);
  root.style.setProperty("--t-bg-input-hover", ui.bgInputHover);
  root.style.setProperty("--t-bg-elevated", ui.bgElevated);
  root.style.setProperty("--t-bg-modal", ui.bgModal);
  root.style.setProperty("--t-border", ui.border);
  root.style.setProperty("--t-border-hover", ui.borderHover);
  root.style.setProperty("--t-text-dim", ui.textDim);
  root.style.setProperty("--t-text-muted", ui.textMuted);
  root.style.setProperty("--t-text-secondary", ui.textSecondary);
  root.style.setProperty("--t-text-primary", ui.textPrimary);
  root.style.setProperty("--t-text-bright", ui.textBright);
  root.style.setProperty("--t-accent", ui.accent);
  // Foreground for text/icons sitting ON the accent. Uses the WCAG
  // black-vs-white crossover (luminance >= 0.179 → black beats white), NOT
  // appearanceFromColor's 0.5 threshold: 0.5 answers "does this theme read
  // as light or dark overall," a different question from "which text color
  // has more contrast against this exact background." At 0.5 the default
  // accent (#57c7d8, luminance 0.478) would get white text at 1.99:1
  // contrast instead of black at 10.57:1. Unparseable colors fall back to
  // white, mirroring appearanceFromColor's "dark" fallback.
  root.style.setProperty("--t-on-accent", prefersDarkForeground(ui.accent) ? "#000000" : "#ffffff");
  // MCP provenance marking. Deliberately not --t-accent: that already means
  // active tab, active pane, and broadcast.
  const baseLuminance = luminanceFromHex(ui.bgBase);
  root.style.setProperty("--t-mcp", baseLuminance !== null && baseLuminance >= 0.5 ? "#7c3aed" : "#a78bfa");
  root.style.setProperty("--t-accent-hover", ui.accentHover);
  root.style.setProperty("--t-tab-bg", ui.tabBg);
  root.style.setProperty("--t-tab-active-bg", ui.tabActiveBg);
  root.style.setProperty("--t-tab-active-text", ui.tabActiveText);
  root.style.setProperty("--t-tab-active-border", ui.tabActiveBorder);
  root.style.setProperty("--t-vault-tab-bg", ui.vaultTabBg);
  root.style.setProperty("--t-vault-tab-active-bg", ui.vaultTabActiveBg);
  root.style.setProperty("--t-status-connected", ui.statusConnected);
  root.style.setProperty("--t-status-error", ui.statusError);
  root.style.setProperty("--t-status-connecting", ui.statusConnecting);
  root.style.setProperty("--t-status-warning", ui.statusWarning);
  root.style.setProperty("--t-text-notice", ui.textNotice);
  root.style.setProperty("--t-font-family", withFlagEmojiFallback(theme.uiFontFamily));
  root.style.setProperty("--t-font-size", `${theme.uiFontSize}px`);
  root.style.setProperty("--t-terminal-foreground", theme.terminal.foreground);
  root.style.setProperty("--t-terminal-green", theme.terminal.green);
  root.style.setProperty("--t-terminal-cyan", theme.terminal.cyan);
  root.style.setProperty("--t-terminal-yellow", theme.terminal.yellow);
  const termFont = terminalFontStack(theme.terminalFontFamily);
  root.style.setProperty("--t-terminal-font-family", termFont);
  root.style.setProperty("--t-terminal-font-size", `${theme.terminalFontSize}px`);
  loadTerminalFont(document, termFont, theme.terminalFontSize);
  // Derive light/dark from the base bg so globals.css can override the
  // dark-baked shadow/ring/highlight tokens under :root[data-appearance="light"].
  root.setAttribute("data-appearance", appearanceFromColor(ui.bgBase));
  // Android only: status/nav bar icons contrast with the theme, not the phone dark mode.
  syncSystemBars(ui.bgBase);
  window.dispatchEvent(new CustomEvent("theme-preview", { detail: theme }));
}

export function useApplyTheme() {
  const getActiveTheme = useThemeStore((s) => s.getActiveTheme);
  const effectiveThemeId = useThemeStore((s) => s.getEffectiveThemeId());
  // Sync and startup can restore the selection before its plugin registers.
  const pluginTheme = usePluginStore((s) => s.pluginThemes.get(effectiveThemeId));
  const customThemes = useThemeStore((s) => s.customThemes);
  const mode = useThemeStore((s) => s.mode);
  const resolvedPhase = useThemeStore((s) => s.resolvedPhase);
  // Folded into the active theme by getActiveTheme, so it has to re-run the
  // DOM apply — and with it the theme-preview event live terminals listen on.
  const terminalFontSize = useUIStore((s) => s.terminalFontSize);
  // Android: Material You re-derives from these (wallpaper palette, phone light/dark).
  const systemPalette = useSystemColorsStore((s) => s.palette);
  const systemDark = useSystemColorsStore((s) => s.dark);

  useEffect(() => {
    applyThemeToDom(getActiveTheme());
  }, [effectiveThemeId, pluginTheme, customThemes, mode, resolvedPhase, terminalFontSize, systemPalette, systemDark, getActiveTheme]);
}
