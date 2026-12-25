// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import ShortcutsSection from "./ShortcutsSection";
import { useShortcutStore } from "@/stores/shortcutStore";
import { getPlatform } from "@/utils/platform";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => "linux") }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const omniRow = () => render(<ShortcutsSection />).container.querySelector('[data-shortcut-row="omni"]')!.textContent;

beforeEach(async () => {
  await getPlatform();
  useShortcutStore.getState().resetAll();
});
afterEach(cleanup);

test("Omni Search names its terminal key while Ctrl+K goes to the shell", () => {
  expect(omniRow()).toContain("settings.shortcuts.descInTerminal");
});

test("Omni Search has one description once the user picks a key", () => {
  useShortcutStore.getState().setKey("omni", "j", true, false, false);
  expect(omniRow()).toContain("settings.shortcuts.items.omni.desc");
});
