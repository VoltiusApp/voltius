import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { PluginManifest } from "@/plugins/api";

const loaded = vi.hoisted(() => ({ list: [] as PluginManifest[] }));
vi.mock("@/plugins/runtime", () => ({ getLoadedPlugins: () => loaded.list }));
vi.mock("@/components/settings/settingsSections", () => ({
  renderSettingsSection: (s: string) => <div data-testid="builtin-section">{s}</div>,
}));
vi.mock("@/components/shared/Modal", () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/utils/platform", () => ({ isMobilePlatform: (p: string | null) => p === "android" || p === "ios", useIsIOS: () => false, useIsAndroid: () => false, useIsMobile: () => false, getPlatformSync: () => "linux", usePlatform: () => "linux" }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

// settingsNav.ts imports `i18n` DIRECTLY (settingsNav.ts:2) and calls i18n.t(),
// so mocking react-i18next does NOT affect nav labels. Mock the nav itself to keep
// the test deterministic and off the real i18n bundle.
vi.mock("@/components/settings/settingsNav", () => ({
  getSettingsNav: () => [
    { id: "appearance", label: "Appearance", icon: "lucide:palette" },
    { id: "plugins", label: "Plugins", icon: "lucide:puzzle" },
    { id: "about", label: "About", icon: "lucide:info" },
  ],
}));

import SettingsModal from "@/components/settings/SettingsModal";
import { useUIStore } from "@/stores/uiStore";
import { usePluginStore } from "@/stores/pluginStore";
import { usePluginRegistryStore } from "@/stores/pluginRegistryStore";
import { useMarketplaceStore } from "@/stores/marketplaceStore";

const manifest = (id: string, defaultEnabled = true): PluginManifest =>
  ({ id, name: id, version: "1.0.0", description: "", permissions: [], defaultEnabled } as PluginManifest);

const AI_PAGE = {
  id: "plugin-ai-agent:settings",
  label: "AI Agent",
  icon: "lucide:sparkles",
  component: () => <div data-testid="ai-page">ai page body</div>,
};
const GIST_PAGE = {
  id: "plugin-gist-sync:gist-sync-settings",
  label: "GitHub Gist Sync",
  icon: "lucide:github",
  component: () => <div data-testid="gist-page">gist page body</div>,
};

beforeEach(() => {
  localStorage.clear();
  loaded.list = [manifest("plugin-ai-agent"), manifest("plugin-gist-sync")];
  usePluginStore.setState({
    settingsPages: new Map([
      [AI_PAGE.id, AI_PAGE],
      [GIST_PAGE.id, GIST_PAGE],
    ]),
  });
  usePluginRegistryStore.setState({ overrides: {} });
  useMarketplaceStore.setState({ installedMeta: [] });
  useUIStore.setState({
    settingsOpen: true,
    settingsSection: "plugins",
    settingsSubPage: null,
    settingsPluginPageId: null,
    pluginsNavExpanded: true,
  });
});
afterEach(cleanup);

const childButton = (label: string) =>
  screen.getAllByRole("button").find((b) => b.textContent === label);

test("renders an enabled plugin's page as a nav child", () => {
  render(<SettingsModal />);
  expect(childButton("AI Agent")).toBeTruthy();
  expect(childButton("GitHub Gist Sync")).toBeTruthy();
});

test("hides a child whose plugin is disabled", () => {
  usePluginRegistryStore.setState({ overrides: { "plugin-ai-agent": false } });
  render(<SettingsModal />);
  expect(childButton("AI Agent")).toBeFalsy();
  expect(childButton("GitHub Gist Sync")).toBeTruthy();
});

test("an installed plugin whose manifest says defaultEnabled:false still gets its nav child", () => {
  loaded.list = [manifest("plugin-ai-agent", false), manifest("plugin-gist-sync")];
  useMarketplaceStore.setState({
    installedMeta: [{ id: "plugin-ai-agent", version: "1.0.0", sourceId: "voltius", hash: "abc" }],
  });
  render(<SettingsModal />);
  expect(childButton("AI Agent")).toBeTruthy();
});

test("a bundled plugin with defaultEnabled:false and no override stays out of the nav", () => {
  loaded.list = [manifest("plugin-ai-agent", false), manifest("plugin-gist-sync")];
  render(<SettingsModal />);
  expect(childButton("AI Agent")).toBeFalsy();
});

test("clicking a child renders that page in the content pane", () => {
  render(<SettingsModal />);
  fireEvent.click(childButton("AI Agent") as HTMLElement);
  expect(screen.getByTestId("ai-page")).toBeTruthy();
  expect(screen.queryByTestId("builtin-section")).toBeNull();
  expect(useUIStore.getState().settingsPluginPageId).toBe("plugin-ai-agent:settings");
});

test("the chevron collapses the group without changing the pane", () => {
  render(<SettingsModal />);
  fireEvent.click(screen.getByLabelText("settings.chrome.collapsePluginGroup"));
  expect(childButton("AI Agent")).toBeFalsy();
  expect(screen.getByTestId("builtin-section").textContent).toBe("plugins");
  expect(useUIStore.getState().settingsSection).toBe("plugins");
});

test("a selected child force-expands a collapsed group", () => {
  useUIStore.setState({ pluginsNavExpanded: false, settingsPluginPageId: AI_PAGE.id, settingsSection: "plugins" });
  render(<SettingsModal />);
  expect(childButton("AI Agent")).toBeTruthy();
  expect(screen.getByTestId("ai-page")).toBeTruthy();
});

test("clicking the Plugins row navigates and re-expands, never collapses", () => {
  useUIStore.setState({ pluginsNavExpanded: false, settingsSection: "appearance" });
  render(<SettingsModal />);
  fireEvent.click(childButton("Plugins") as HTMLElement);
  expect(useUIStore.getState().settingsSection).toBe("plugins");
  expect(useUIStore.getState().pluginsNavExpanded).toBe(true);
  expect(childButton("AI Agent")).toBeTruthy();
});

test("selecting a builtin section drops the plugin pane", () => {
  useUIStore.setState({ settingsPluginPageId: AI_PAGE.id });
  render(<SettingsModal />);
  fireEvent.click(childButton("Appearance") as HTMLElement);
  expect(screen.queryByTestId("ai-page")).toBeNull();
  expect(screen.getByTestId("builtin-section").textContent).toBe("appearance");
});

test("the chevron is a SIBLING of the row button, never nested inside it", () => {
  // A <button> inside a <button> is invalid HTML; React renders it and clicks misbehave.
  render(<SettingsModal />);
  const chevron = screen.getByLabelText("settings.chrome.collapsePluginGroup");
  expect(chevron.closest("button")).toBe(chevron);
  screen.getAllByRole("button").forEach((b) => {
    expect(b.querySelector("button")).toBeNull();
  });
});

test("no chevron when no plugin contributes a page", () => {
  usePluginStore.setState({ settingsPages: new Map() });
  render(<SettingsModal />);
  expect(screen.queryByLabelText("settings.chrome.collapsePluginGroup")).toBeNull();
  expect(screen.queryByLabelText("settings.chrome.expandPluginGroup")).toBeNull();
});

test("an unresolvable plugin target falls back to the plugins section", () => {
  useUIStore.setState({ settingsPluginPageId: "plugin-gone:settings", settingsSection: "plugins" });
  render(<SettingsModal />);
  expect(useUIStore.getState().settingsPluginPageId).toBeNull();
  expect(screen.getByTestId("builtin-section").textContent).toBe("plugins");
});

test("a disabled plugin's page still renders when reached directly", () => {
  useUIStore.setState({ settingsPluginPageId: AI_PAGE.id, settingsSection: "plugins" });
  usePluginRegistryStore.setState({ overrides: { "plugin-ai-agent": false } });
  render(<SettingsModal />);
  expect(screen.getByTestId("ai-page")).toBeTruthy();
  expect(useUIStore.getState().settingsPluginPageId).toBe(AI_PAGE.id);
});

// Fresh-install path: gist-sync registers its settings page before
// its isActive() gate, so a disabled plugin's page must still open via a
// non-nav-gated entry point (a gear icon, a "Configure" button).
test("a disabled plugin's page opened via openSettings is retained, not wiped", () => {
  useUIStore.setState({ settingsOpen: false });
  usePluginRegistryStore.setState({ overrides: { "plugin-ai-agent": false } });
  useUIStore.getState().openSettings("plugins", AI_PAGE.id);
  render(<SettingsModal />);
  expect(screen.getByTestId("ai-page")).toBeTruthy();
  expect(useUIStore.getState().settingsPluginPageId).toBe(AI_PAGE.id);
});

test("a deep-link opens straight onto the plugin page", () => {
  useUIStore.setState({ settingsOpen: false });
  useUIStore.getState().openSettings("plugins", GIST_PAGE.id);
  render(<SettingsModal />);
  expect(screen.getByTestId("gist-page")).toBeTruthy();
});

test("uninstalling the owner clears a still-registered page", () => {
  useUIStore.setState({ settingsPluginPageId: AI_PAGE.id, settingsSection: "plugins" });
  loaded.list = [manifest("plugin-gist-sync")]; // page stays in settingsPages
  render(<SettingsModal />);
  expect(useUIStore.getState().settingsPluginPageId).toBeNull();
});

test("an attributable but unregistered page clears", () => {
  useUIStore.setState({ settingsPluginPageId: "plugin-ai-agent:gone", settingsSection: "plugins" });
  render(<SettingsModal />);
  expect(useUIStore.getState().settingsPluginPageId).toBeNull();
});
