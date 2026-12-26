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

import type { PairEnds } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { useUIStore } from "@/stores/uiStore";
import { NewSessionPopover } from "./NewSessionPopover";

const recent: PairEnds = {
  left: { kind: "remote", connectionId: "web", path: "/var/www" },
  right: { kind: "remote", connectionId: "nas", path: "/backups" },
};
const onClose = vi.fn();

beforeEach(() => {
  onClose.mockClear();
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [recent] });
  useUIStore.setState({ sftpPanelOpen: false, pendingSftpPair: null });
});
afterEach(cleanup);

test("Enter opens the pair the arrows are on, listed before the hosts", () => {
  render(<NewSessionPopover open anchorRef={{ current: document.createElement("button") }} onClose={onClose} />);
  expect(screen.getByText("web ↔ nas")).toBeTruthy();

  fireEvent.keyDown(window, { key: "Enter" });

  expect(useUIStore.getState()).toMatchObject({ sftpPanelOpen: true, pendingSftpPair: { pair: recent } });
  expect(onClose).toHaveBeenCalled();
});
