import { test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import type { PluginManifest } from "@/plugins/api";

// Reproduces the Task 3 fix: a desktopOnly seeded plugin is
// still loaded on Android but hidden from the Installed list by visiblePlugins — an
// update for it must not be counted in the tab's "N updates" badge either, since
// there is no row anywhere on Android to offer it through.

const catalogEntry = (id: string, name: string, version = "1.0.0") =>
  ({ id, name, author: "Voltius", description: "", repo: "", version, tags: [], theme: false, sourceId: "voltius" });

const manifest = (id: string, extra: Partial<PluginManifest> = {}): PluginManifest =>
  ({ id, name: id, version: "1.0.0", description: "", permissions: [], ...extra } as PluginManifest);

const loaded = vi.hoisted(() => ({ list: [] as PluginManifest[] }));
vi.mock("@/plugins/runtime", () => ({
  getLoadedPlugins: () => loaded.list,
  setPluginActive: vi.fn(),
  pluginStorageGet: vi.fn(async () => null),
  pluginStorageSet: vi.fn(async () => {}),
}));

const marketplaceState = vi.hoisted(() => ({
  installedMeta: [] as unknown[],
  catalog: [] as unknown[],
  catalogLoading: false,
  installing: new Set<string>(),
  uninstallPlugin: vi.fn(async () => {}),
  uninstallSeededPlugin: vi.fn(async () => {}),
  reloadPlugin: vi.fn(async () => {}),
  scanLocal: vi.fn(async () => {}),
  installPlugin: vi.fn(async () => {}),
  fetchManifest: vi.fn(async () => ({ manifest: { permissions: [] }, manifestText: "" })),
  fetchCatalog: vi.fn(async () => {}),
  appVersion: null as string | null,
  loadAppVersion: vi.fn(async () => {}),
}));
const FIRST_PARTY_SOURCE = vi.hoisted(() => ({ id: "voltius", name: "Voltius Marketplace", url: "", enabled: true, deletable: false }));
vi.mock("@/stores/marketplaceStore", () => ({
  useMarketplaceStore: (selector?: (s: typeof marketplaceState) => unknown) =>
    selector ? selector(marketplaceState) : marketplaceState,
  FIRST_PARTY_SOURCE,
}));
vi.mock("@/hooks/usePluginSyncSwitch", () => ({ usePluginSyncGlobalReason: () => null, usePluginSyncSwitch: () => ({ synced: true, reason: null, toggle: () => {} }) }));
vi.mock("@/stores/notificationStore", () => ({ APP_SOURCE: { kind: "app" },
  useNotificationStore: Object.assign(() => ({ push: vi.fn() }), { getState: () => ({ push: vi.fn() }) }),
}));
vi.mock("@/stores/toggleSettingsStore", () => ({ getToggle: () => false, useToggle: () => [false, () => {}] }));
vi.mock("@/components/shared/ToolbarViewControls", () => ({ useFilterShortcut: () => {} }));
vi.mock("@/components/shared/Toggle", () => ({ Toggle: () => null }));
vi.mock("@/components/settings/sections/PluginPermissionModal", () => ({ PluginPermissionModal: () => null }));
vi.mock("@/components/shared/ConfirmModal", () => ({ ConfirmModal: () => null }));
// Controllable per-test: which loaded ids have a real seeded (app-bundled)
// artifact behind them — Fix 5's hasSeededArtifact-style guard on the update
// counter reads this before counting a seeded id's update.
const seeded = vi.hoisted(() => ({ entries: new Map<string, unknown>() }));
vi.mock("@/stores/seededTombstoneStore", () => ({
  useSeededTombstoneStore: Object.assign((sel?: (s: { removed: string[] }) => unknown) => sel ? sel({ removed: [] }) : { removed: [] }, {
    getState: () => ({ removed: [], isRemoved: () => false }),
  }),
  loadSeededEntries: vi.fn(async () => seeded.entries),
}));
const androidFlag = vi.hoisted(() => ({ value: false }));
vi.mock("@/utils/platform", () => ({ isMobilePlatform: (p: string | null) => p === "android" || p === "ios", useIsIOS: () => false, useIsAndroid: () => androidFlag.value, useIsMobile: () => androidFlag.value }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));

import PluginsSection from "@/components/settings/sections/PluginsSection";
import { useUIStore } from "@/stores/uiStore";
import { usePluginRegistryStore } from "@/stores/pluginRegistryStore";

afterEach(() => {
  cleanup();
  androidFlag.value = false;
  marketplaceState.installedMeta = [];
  marketplaceState.catalog = [];
  marketplaceState.appVersion = null;
  loaded.list = [];
  seeded.entries = new Map();
  usePluginRegistryStore.setState({ overrides: {} });
  useUIStore.setState({ settingsSection: "plugins", settingsPluginPageId: null, settingsSubPage: null, pluginBrowseRequest: null });
});

test("a desktopOnly seeded plugin's update is counted and shown on desktop", async () => {
  androidFlag.value = false;
  loaded.list = [manifest("plugin-gist-sync", { version: "1.0.0", desktopOnly: true })];
  seeded.entries = new Map([["plugin-gist-sync", { folder: "gist-sync", manifest: loaded.list[0] }]]);
  marketplaceState.catalog = [
    catalogEntry("plugin-gist-sync", "GitHub Gist Sync", "2.0.0"),
  ];
  render(<PluginsSection />);
  expect(await screen.findByText(/updateCount/)).toBeTruthy();
});

test("a desktopOnly seeded plugin's update is NOT counted or shown on Android (no row exists to act on it)", async () => {
  androidFlag.value = true;
  loaded.list = [manifest("plugin-gist-sync", { version: "1.0.0", desktopOnly: true })];
  seeded.entries = new Map([["plugin-gist-sync", { folder: "gist-sync", manifest: loaded.list[0] }]]);
  marketplaceState.catalog = [
    catalogEntry("plugin-gist-sync", "GitHub Gist Sync", "2.0.0"),
  ];
  render(<PluginsSection />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(screen.queryByText(/updateCount/)).toBeNull();
});

test.each([
  ["a desktop-only plugin on a phone", { desktopOnly: true }, true],
  ["a plugin that needs a newer app", { minAppVersion: "9.0.0" }, false],
])("an update that can't be installed is not counted: %s", async (_name, extra, mobile) => {
  androidFlag.value = mobile;
  marketplaceState.appVersion = "1.0.0";
  marketplaceState.installedMeta = [{ id: "ext", version: "1.0.0", sourceId: "voltius", hash: null }];
  marketplaceState.catalog = [{ ...catalogEntry("ext", "Ext", "2.0.0"), ...extra }];
  render(<PluginsSection />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(screen.queryByText(/updateCount/)).toBeNull();
});

// A loaded id with no real seeded artifact must never count toward "N updates" —
// same guard as the Update button itself (PluginsSection.InstalledTab.test.tsx).
test("a loaded id with no real seeded artifact is never counted, even with a matching newer catalogue entry", async () => {
  androidFlag.value = false;
  loaded.list = [manifest("plugin-docker", { version: "1.0.0" })];
  seeded.entries = new Map(); // no artifact behind this id
  marketplaceState.catalog = [
    catalogEntry("plugin-docker", "Docker", "2.0.0"),
  ];
  render(<PluginsSection />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(screen.queryByText(/updateCount/)).toBeNull();
});

test("a non-desktopOnly seeded plugin's update is still counted on Android", async () => {
  androidFlag.value = true;
  loaded.list = [manifest("plugin-docker", { version: "1.0.0" })];
  seeded.entries = new Map([["plugin-docker", { folder: "docker", manifest: loaded.list[0] }]]);
  marketplaceState.catalog = [
    catalogEntry("plugin-docker", "Docker", "2.0.0"),
  ];
  render(<PluginsSection />);
  expect(await screen.findByText(/updateCount/)).toBeTruthy();
});

test("a browse request opens the Browse tab filtered to that plugin and is consumed", async () => {
  marketplaceState.catalog = [catalogEntry("plugin-proxmox", "Proxmox"), catalogEntry("plugin-docker", "Docker")];
  useUIStore.setState({ pluginBrowseRequest: { query: "Proxmox" } });
  render(<PluginsSection />);
  expect(await screen.findByDisplayValue("Proxmox")).toBeTruthy();
  expect(screen.getByText("Proxmox")).toBeTruthy();
  expect(screen.queryByText("Docker")).toBeNull();
  expect(useUIStore.getState().pluginBrowseRequest).toBeNull();
});

test("a tag browse request preselects the tag and keeps theme entries that only set the theme flag", async () => {
  marketplaceState.catalog = [
    { ...catalogEntry("navy", "Navy"), tags: ["theme", "dark"], theme: true },
    { ...catalogEntry("flagged", "Flagged"), theme: true },
    catalogEntry("plugin-docker", "Docker"),
  ];
  useUIStore.setState({ pluginBrowseRequest: { tag: "theme" } });
  render(<PluginsSection />);
  expect(await screen.findByText("Navy")).toBeTruthy();
  expect(screen.getByText("Flagged")).toBeTruthy();
  expect(screen.queryByText("Docker")).toBeNull();
  expect(screen.getByRole("button", { name: "theme" }).getAttribute("aria-pressed")).toBe("true");
  expect(useUIStore.getState().pluginBrowseRequest).toBeNull();
});

test("a browse request arriving while the Installed tab is open switches to Browse", async () => {
  marketplaceState.catalog = [catalogEntry("plugin-proxmox", "Proxmox"), catalogEntry("plugin-docker", "Docker")];
  render(<PluginsSection />);
  expect(screen.queryByDisplayValue("Proxmox")).toBeNull();
  act(() => { useUIStore.setState({ pluginBrowseRequest: { query: "Proxmox" } }); });
  expect(await screen.findByDisplayValue("Proxmox")).toBeTruthy();
  expect(screen.queryByText("Docker")).toBeNull();
});

test("with installs turned off, Browse shows one notice and locks each Install button without a per-row note", async () => {
  const { usePolicyStore } = await import("@/stores/policyStore");
  usePolicyStore.setState({ machine: { policy: { "plugins.allowInstall": false }, defaults: {} } });
  marketplaceState.catalog = [catalogEntry("plugin-proxmox", "Proxmox"), catalogEntry("plugin-docker", "Docker")];
  useUIStore.setState({ pluginBrowseRequest: {} });
  try {
    render(<PluginsSection />);
    expect(await screen.findByText("settings.plugins.browse.installsOff")).toBeTruthy();
    const installs = screen.getAllByText("settings.plugins.browse.install").map((el) => el.closest("button")!);
    expect(installs).toHaveLength(2);
    expect(installs.every((b) => b.closest("fieldset[disabled]"))).toBe(true);
    expect(screen.queryByText("common.policy.managed")).toBeNull();
  } finally {
    usePolicyStore.setState({ machine: { policy: {}, defaults: {} } });
  }
});
