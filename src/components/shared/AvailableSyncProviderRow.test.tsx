import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { MarketplacePlugin } from "@/stores/marketplaceStore";

const h = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/utils/platform", async (orig) => ({
  ...(await orig<typeof import("@/utils/platform")>()),
  useIsMobile: () => h.mobile,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { AvailableSyncProviderRow } from "./AvailableSyncProviderRow";

const plugin = { id: "p", name: "P", desktopOnly: true } as MarketplacePlugin;
const show = () => render(<AvailableSyncProviderRow plugin={plugin} appVersion="1.0.0" busy={false} onInstall={() => {}} />);
afterEach(cleanup);

test("a desktop-only provider shows the reason instead of Install on a phone", () => {
  h.mobile = true;
  show();
  expect(screen.getByText("settings.appearance.marketplace.desktopOnly")).toBeTruthy();
  expect(screen.queryByText("settings.plugins.browse.install")).toBeNull();
});

test("a desktop-only provider can be installed on desktop", () => {
  h.mobile = false;
  show();
  expect(screen.getByText("settings.plugins.browse.install")).toBeTruthy();
});
