// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, name: id })) }));
vi.mock("@/services/myDevices", () => ({ useMyDevices: () => [], routeLabel: () => "" }));
vi.mock("@/hooks/useWslDistros", () => ({ useWslDistros: () => [] }));

import type { PairEnds } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { useUIStore } from "@/stores/uiStore";
import { SftpPairsSection } from "./SftpPairsSection";

const ends = (left: string, right: string): PairEnds => ({
  left: { kind: "remote", connectionId: left, path: "/l" },
  right: { kind: "remote", connectionId: right, path: "/r" },
});

beforeEach(() => {
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [] });
  useUIStore.setState({ sftpPanelOpen: false, pendingSftpPair: null });
});
afterEach(cleanup);

test("nothing is shown without a pair", () => {
  expect(render(<SftpPairsSection />).container.firstChild).toBeNull();
});

test("a card opens its pair on the SFTP page", () => {
  useRecentPairsStore.getState().note(ends("a", "b"));
  render(<SftpPairsSection />);

  fireEvent.click(screen.getByRole("button"));

  expect(screen.getByText("/l · /r")).toBeTruthy();
  expect(useUIStore.getState()).toMatchObject({ sftpPanelOpen: true, pendingSftpPair: { pair: ends("a", "b") } });
});

test("four cards at most, a saved pair this device cannot open after the others and greyed out", () => {
  useSftpPairsStore.getState().save({ name: "broken", ...ends("a", "gone") });
  useRecentPairsStore.getState().note(ends("a", "b"));
  render(<SftpPairsSection />);
  expect(screen.getAllByRole("button").map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, true]);
  cleanup();

  for (const other of ["c", "d", "e", "f"]) useRecentPairsStore.getState().note(ends("a", other));
  render(<SftpPairsSection />);
  expect(screen.getAllByRole("button")).toHaveLength(4);
  expect(screen.queryByText("broken")).toBeNull();
});
