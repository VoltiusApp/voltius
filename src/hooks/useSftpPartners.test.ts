// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Connection } from "@/types";

const h = vi.hoisted(() => ({ known: ["web", "nas"] }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn(), getDeviceId: async () => "self", onRemotePayloadMerged: vi.fn() }));
vi.mock("@/stores/connectionStore", () => ({
  findAnyConnection: (id: string) => (h.known.includes(id) ? { id, name: id } : undefined),
  useConnectionStore: { getState: () => ({ teamConnections: {} }) },
}));

import type { PairEndpoint } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { useSftpPartners } from "./useSftpPartners";

const web = { id: "web", name: "web" } as Connection;
const end = (connectionId: string, path: string): PairEndpoint => ({ kind: "remote", connectionId, path });
const home: PairEndpoint = { kind: "local", path: "/home/u" };
const partners = (localPane = true) => renderHook(() => useSftpPartners(web, localPane)).result.current;

beforeEach(() => {
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [] });
});

test("a host without a pair offers this machine and a host to pick", () => {
  expect(partners().map((p) => p.id)).toEqual(["local", "other"]);
  expect(partners(false).map((p) => p.id)).toEqual(["other"]);
  expect(partners(false)[0].open).toEqual({ first: web });
});

test("each pair of the host shows its other side, whichever side that is", () => {
  useSftpPairsStore.getState().save({ name: "Backups", left: end("nas", "/volume1"), right: end("web", "/var/www") });
  useRecentPairsStore.getState().note({ left: end("web", "/etc"), right: home });
  useRecentPairsStore.getState().note({ left: end("nas", "/a"), right: home });

  expect(partners().map(({ label, hint, icon }) => [label, hint, icon])).toEqual([
    ["nas", "/volume1", "lucide:bookmark"],
    ["fileTransfer.common.localMachine", "/home/u", "lucide:history"],
    ["hosts.card.sftpOtherHost", undefined, "lucide:search"],
  ]);
});

test("a pair that cannot be opened is greyed with the reason", () => {
  useSftpPairsStore.getState().save({ name: "Lost", left: end("web", "/"), right: end("gone", "/") });
  expect(partners()[0]).toMatchObject({ label: "Lost", disabledReason: "fileTransfer.pairs.hostUnavailable", open: undefined });

  useSftpPairsStore.setState({ rows: {} });
  useSftpPairsStore.getState().save({ name: "Local", left: end("web", "/"), right: home });
  expect(partners(false)[0].disabledReason).toBe("fileTransfer.pairs.noLocalPane");
});
