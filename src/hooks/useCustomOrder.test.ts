// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { SortKeyEntry } from "@/utils/orderKeys";
import type { SortMode } from "@/utils/sortMode";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
const h = vi.hoisted(() => ({
  setSortKeys: vi.fn<(type: string, entries: SortKeyEntry[]) => Promise<void>>(async () => {}),
  appToast: vi.fn(),
  readOnlyId: undefined as string | undefined,
}));
vi.mock("@/services/vaultObjectStores", () => ({ storeObjectPorts: { setSortKeys: h.setSortKeys } }));
vi.mock("@/services/appToast", () => ({ appToast: h.appToast }));
vi.mock("@/hooks/usePermission", () => ({
  usePermissions: () => (_permission: string, _vaultId: string, id?: string) => id !== h.readOnlyId,
}));

import { useCustomOrder } from "./useCustomOrder";

const hosts = [
  { id: "a", sort_key: "1" },
  { id: "b", sort_key: "2" },
  { id: "c", sort_key: "3" },
  { id: "d", sort_key: "4" },
];

function order(sortMode: SortMode, filtering = false) {
  const onError = vi.fn();
  const reorder = renderHook(() => useCustomOrder({
    sortMode,
    filtering,
    layout: "list",
    lists: { hosts: { type: "connection", items: hosts } },
    onError,
  })).result.current;
  return { reorder, onError };
}

beforeEach(() => {
  h.setSortKeys.mockReset();
  h.setSortKeys.mockImplementation(async () => {});
  h.appToast.mockClear();
  h.readOnlyId = undefined;
});

test("no reorder outside the custom sort", () => {
  expect(order("name-asc").reorder).toBeUndefined();
});

test("a search blocks the reorder", () => {
  expect(order("custom", true).reorder?.blockedReason("hosts", ["a"])).toBe("shared.reorder.clearSearch");
});

test("one read-only item blocks the reorder", () => {
  h.readOnlyId = "b";
  const { reorder } = order("custom");
  expect(reorder?.blockedReason("hosts", ["a", "b"])).toBe("shared.reorder.readOnly");
  expect(reorder?.blockedReason("hosts", ["a"])).toBeNull();
});

test("a drop writes a key between its new neighbours", () => {
  const { reorder } = order("custom");
  expect(reorder?.axis).toBe("y");
  reorder?.onReorder("hosts", ["d"], "b", "before");
  expect(h.setSortKeys).toHaveBeenCalledTimes(1);
  const [type, entries] = h.setSortKeys.mock.calls[0];
  expect(type).toBe("connection");
  expect(entries).toHaveLength(1);
  expect(entries[0].id).toBe("d");
  const key = entries[0].sort_key!;
  expect(["2", key, "1"].sort()).toEqual(["1", key, "2"]);
});

test("an id outside the list writes nothing", () => {
  order("custom").reorder?.onReorder("hosts", ["b", "x"], "d", "after");
  expect(h.setSortKeys).not.toHaveBeenCalled();
});

test("a failed write reaches onError", async () => {
  h.setSortKeys.mockRejectedValueOnce(new Error("offline"));
  const { reorder, onError } = order("custom");
  reorder?.onReorder("hosts", ["d"], "b", "before");
  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("offline"));
});

test("a blocked drop is an info toast, not an error", () => {
  const { reorder, onError } = order("custom", true);
  reorder?.onBlocked("shared.reorder.clearSearch");
  expect(h.appToast).toHaveBeenCalledWith("info", "shared.reorder.clearSearch");
  expect(onError).not.toHaveBeenCalled();
});
