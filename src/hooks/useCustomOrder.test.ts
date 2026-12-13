// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { SortKeyEntry } from "@/utils/orderKeys";
import type { SortMode } from "@/utils/sortMode";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
const h = vi.hoisted(() => ({ setSortKeys: vi.fn<(type: string, entries: SortKeyEntry[]) => Promise<void>>(async () => {}) }));
vi.mock("@/services/vaultObjectStores", () => ({ storeObjectPorts: { setSortKeys: h.setSortKeys } }));

import { useCustomOrder } from "./useCustomOrder";

const hosts = [
  { id: "a", sort_key: "1" },
  { id: "b", sort_key: "2" },
  { id: "c", sort_key: "3" },
  { id: "d", sort_key: "4" },
];

function order(sortMode: SortMode, opts: { filtering?: boolean; readOnlyId?: string } = {}) {
  return renderHook(() => useCustomOrder({
    sortMode,
    filtering: opts.filtering ?? false,
    layout: "list",
    lists: { hosts: { type: "connection", items: hosts } },
    can: (_permission, _vaultId, id) => id !== opts.readOnlyId,
    onError: vi.fn(),
  })).result.current;
}

beforeEach(() => h.setSortKeys.mockClear());

test("no reorder outside the custom sort", () => {
  expect(order("name-asc")).toBeUndefined();
});

test("a search blocks the reorder", () => {
  expect(order("custom", { filtering: true })?.blockedReason("hosts", ["a"])).toBe("shared.reorder.clearSearch");
});

test("one read-only item blocks the reorder", () => {
  const reorder = order("custom", { readOnlyId: "b" });
  expect(reorder?.blockedReason("hosts", ["a", "b"])).toBe("shared.reorder.readOnly");
  expect(reorder?.blockedReason("hosts", ["a"])).toBeNull();
});

test("a drop writes a key between its new neighbours", () => {
  const reorder = order("custom");
  expect(reorder?.axis).toBe("y");
  reorder?.onReorder("hosts", ["d"], "b", "before");
  expect(h.setSortKeys).toHaveBeenCalledTimes(1);
  const [type, entries] = h.setSortKeys.mock.calls[0];
  expect(type).toBe("connection");
  expect(entries).toHaveLength(1);
  expect(entries[0].id).toBe("d");
  expect(entries[0].sort_key! > "1" && entries[0].sort_key! < "2").toBe(true);
});

test("an id outside the list writes nothing", () => {
  order("custom")?.onReorder("hosts", ["b", "x"], "d", "after");
  expect(h.setSortKeys).not.toHaveBeenCalled();
});
