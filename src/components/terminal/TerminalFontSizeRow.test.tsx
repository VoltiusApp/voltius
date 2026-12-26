// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }), initReactI18next: { type: "3rdParty", init: () => {} } }));

import { MAX_TERMINAL_FONT_SIZE, useUIStore } from "@/stores/uiStore";
import { useThemeStore } from "@/stores/themeStore";
import { TerminalFontSizeRow } from "./TerminalFontSizeRow";

const key = (k: string) => `settings.appearance.terminalFontSize.${k}`;
const override = () => useUIStore.getState().terminalFontSize;
let themeSize: number;

beforeEach(() => {
  useUIStore.getState().setTerminalFontSize(null);
  themeSize = useThemeStore.getState().getActiveTheme().terminalFontSize;
});
afterEach(cleanup);

test("shows the theme's font and size, and the buttons step the size by one pixel", () => {
  render(<TerminalFontSizeRow />);
  expect(screen.getByText(`${themeSize}px`)).toBeTruthy();
  expect(screen.queryByTitle(key("resetTitle"))).toBeNull();
  fireEvent.click(screen.getByTitle(key("zoomIn")));
  expect(override()).toBe(themeSize + 1);
  fireEvent.click(screen.getByTitle(key("zoomOut")));
  fireEvent.click(screen.getByTitle(key("zoomOut")));
  expect(override()).toBe(themeSize - 1);
});

test("reset appears once the size leaves the theme's, and goes back to it", () => {
  render(<TerminalFontSizeRow />);
  fireEvent.click(screen.getByTitle(key("zoomIn")));
  fireEvent.click(screen.getByTitle(key("resetTitle")));
  expect(override()).toBeNull();
  expect(screen.queryByTitle(key("resetTitle"))).toBeNull();
});

test("clicking the value lets you type a size, kept within the limits", async () => {
  render(<TerminalFontSizeRow />);
  fireEvent.click(screen.getByTitle(key("clickHint")));
  const input = screen.getByLabelText(key("title"));
  await act(async () => {
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.keyDown(input, { key: "Enter" });
  });
  expect(override()).toBe(MAX_TERMINAL_FONT_SIZE);
  expect(screen.getByText(`${MAX_TERMINAL_FONT_SIZE}px`)).toBeTruthy();
});
