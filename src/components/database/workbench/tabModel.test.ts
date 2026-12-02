import { describe, expect, test } from "vitest";
import type { QueryTab, TableTab, WorkbenchTab } from "@/stores/databaseWorkbenchStore";
import {
  cycleTabId,
  insertionIndex,
  moveTarget,
  objectTitle,
  sessionCloseRisk,
  tabNeedsConfirm,
  tabsToClose,
  touchKeepAlive,
} from "./tabModel";

const query = (id: string, sql = "", dirty = false): QueryTab => ({
  id, kind: "query", title: id, sql, dirty,
});
const table = (id: string): TableTab => ({
  id, kind: "table", title: id, view: "data",
  object: { schema: "public", name: id, kind: "table" },
});
const tabs: WorkbenchTab[] = [query("a"), query("b"), table("c"), query("d")];

describe("touchKeepAlive", () => {
  test("moves the active tab to the front and caps the list", () => {
    expect(touchKeepAlive(["a", "b", "c"], "c", ["a", "b", "c"], 8)).toEqual(["c", "a", "b"]);
    expect(touchKeepAlive(["a", "b", "c"], "d", ["a", "b", "c", "d"], 3)).toEqual(["d", "a", "b"]);
  });

  test("drops closed tabs and returns the same list when nothing changed", () => {
    const list = ["a", "b"];
    expect(touchKeepAlive(list, "a", ["a", "b"])).toBe(list);
    expect(touchKeepAlive(["a", "b", "x"], "a", ["a", "b"])).toEqual(["a", "b"]);
  });
});

describe("tab navigation", () => {
  test("cycleTabId wraps in both directions", () => {
    expect(cycleTabId(tabs, "d", 1)).toBe("a");
    expect(cycleTabId(tabs, "a", -1)).toBe("d");
    expect(cycleTabId([query("only")], "only", 1)).toBeNull();
  });

  test("tabsToClose covers one, others and to-the-right", () => {
    expect(tabsToClose(tabs, "b", "one")).toEqual(["b"]);
    expect(tabsToClose(tabs, "b", "others")).toEqual(["a", "c", "d"]);
    expect(tabsToClose(tabs, "b", "right")).toEqual(["c", "d"]);
    expect(tabsToClose(tabs, "missing", "others")).toEqual([]);
  });

  test("drag targets resolve to moveTab indexes", () => {
    const boxes = [0, 100, 200, 300].map((left) => ({ left, width: 100 }));
    expect(insertionIndex(boxes, 10)).toBe(0);
    expect(insertionIndex(boxes, 260)).toBe(3);
    expect(insertionIndex(boxes, 999)).toBe(4);
    expect(moveTarget(0, 3)).toBe(2);
    expect(moveTarget(3, 1)).toBe(1);
  });
});

describe("close guards", () => {
  const none = () => false;

  test("dirty non-empty queries and tabs with unsaved edits need confirmation", () => {
    expect(tabNeedsConfirm(query("q", "select 1", true), none)).toBe(true);
    expect(tabNeedsConfirm(query("q", "  ", true), none)).toBe(false);
    expect(tabNeedsConfirm(query("q", "select 1", false), none)).toBe(false);
    expect(tabNeedsConfirm(table("t"), (id) => id === "t")).toBe(true);
  });

  test("sessionCloseRisk reports open transactions and unsaved tabs", () => {
    const transaction = { mode: "manual" as const, open: true, statements: 3 };
    expect(sessionCloseRisk({ tabs, transaction }, none)).toEqual({ transaction: 3, unsavedTabs: 0 });
    expect(
      sessionCloseRisk({ tabs, transaction: { ...transaction, open: false } }, (id) => id === "c"),
    ).toEqual({ transaction: null, unsavedTabs: 1 });
    expect(sessionCloseRisk({ tabs, transaction: { ...transaction, open: false } }, none)).toBeNull();
  });
});

test("objectTitle omits the default schema", () => {
  expect(objectTitle({ schema: "public", name: "orders" }, "public")).toBe("orders");
  expect(objectTitle({ schema: "audit", name: "log" }, "public")).toBe("audit.log");
  expect(objectTitle({ schema: "audit", name: "" })).toBe("audit");
});
