import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/lib/invoke", () => ({ invoke: vi.fn(async () => { throw new Error("no tauri"); }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => { throw new Error("no tauri"); }) }));
vi.mock("@/stores/seededTombstoneStore", async (orig) => ({
  ...(await orig<typeof import("@/stores/seededTombstoneStore")>()),
  loadSeededEntries: vi.fn(async () => new Map()),
}));
vi.mock("@/utils/platform", async (orig) => ({
  ...(await orig<typeof import("@/utils/platform")>()),
  useIsMobile: () => h.mobile,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { useMarketplaceStore, type MarketplacePlugin } from "@/stores/marketplaceStore";
import { BrowseTab } from "./PluginsSection";

const plugin = (id: string, extra: Partial<MarketplacePlugin> = {}): MarketplacePlugin =>
  ({ id, name: id, author: "a", description: "", repo: "", version: "1.1.0", tags: [], theme: false, sourceId: "voltius", ...extra });
const fetchManifest = vi.fn(async () => { throw new Error("offline"); });

beforeEach(() => {
  h.mobile = false;
  fetchManifest.mockClear();
  useMarketplaceStore.setState({
    catalog: [plugin("desktop", { desktopOnly: true })], installedMeta: [], appVersion: "1.0.0",
    fetchManifest, fetchCatalog: vi.fn(async () => {}),
  });
});
afterEach(cleanup);

const button = (label: string) => screen.getByText(label).closest("button")!;

test("a desktop-only plugin can't be installed on a phone and says why", () => {
  h.mobile = true;
  render(<BrowseTab />);
  const install = button("settings.plugins.browse.install");
  expect(install.disabled).toBe(true);
  expect(install.title).toBe("settings.appearance.marketplace.desktopOnly");
  fireEvent.click(install);
  expect(fetchManifest).not.toHaveBeenCalled();
});

test("a desktop-only plugin can be installed on desktop", () => {
  render(<BrowseTab />);
  const install = button("settings.plugins.browse.install");
  expect(install.disabled).toBe(false);
  fireEvent.click(install);
  expect(fetchManifest).toHaveBeenCalledOnce();
});

test("a desktop-only plugin already on the phone can't be updated there", () => {
  h.mobile = true;
  useMarketplaceStore.setState({ installedMeta: [{ id: "desktop", version: "1.0.0", sourceId: "voltius", hash: null }] });
  render(<BrowseTab />);
  expect(button("settings.plugins.installed.update").disabled).toBe(true);
});
