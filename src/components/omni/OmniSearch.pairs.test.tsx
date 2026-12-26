// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useAllConnections", () => ({
  useAllConnections: () => ["web", "nas"].map((id) => ({ id, name: id, host: id, username: "u", port: 22, connection_type: "ssh" })),
}));
vi.mock("@/hooks/useLocalShells", () => ({ useLocalShells: () => [] }));
vi.mock("@/services/launch", () => ({ launchHost: vi.fn(), launchQuickConnect: vi.fn(), launchLocalShell: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined), isTauri: () => false }));
vi.mock("@/hooks/useInstallablePlugins", () => ({
  useInstallablePlugins: () => ({ merged: [], taken: new Set(), appVersion: "1.0.0" }),
}));

import type { PairEnds } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { useUIStore } from "@/stores/uiStore";
import OmniSearch from "./OmniSearch";

const recent: PairEnds = {
  left: { kind: "remote", connectionId: "web", path: "/var/www" },
  right: { kind: "remote", connectionId: "nas", path: "/backups" },
};
const onClose = vi.fn();

beforeEach(() => {
  onClose.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [recent] });
  useUIStore.setState({ omniSeed: "web ↔", sftpPanelOpen: false, pendingSftpPair: null });
});
afterEach(cleanup);

test("a pair found by name opens both sides", () => {
  render(<OmniSearch onClose={onClose} />);
  fireEvent.click(screen.getByText("web ↔ nas"));

  expect(useUIStore.getState()).toMatchObject({ sftpPanelOpen: true, pendingSftpPair: { pair: recent } });
  expect(onClose).toHaveBeenCalled();
});

test("a saved pair this device cannot open is greyed and stays put", () => {
  useSftpPairsStore.getState().save({ name: "web ↔ gone", left: recent.left, right: { kind: "remote", connectionId: "gone", path: "/" } });
  render(<OmniSearch onClose={onClose} />);
  fireEvent.click(screen.getByText("web ↔ gone"));

  expect(screen.getByText("web ↔ gone").closest("[role=option]")!.getAttribute("aria-disabled")).toBe("true");
  expect(onClose).not.toHaveBeenCalled();
});
