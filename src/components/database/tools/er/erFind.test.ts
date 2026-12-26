import { expect, test } from "vitest";
import { findTables } from "./erFind";

const items = (...names: string[]) => names.map((table) => ({ table }));
const names = (found: { table: string }[]) => found.map((item) => item.table);

test("ranks prefix matches before contains matches", () => {
  expect(names(findTables(items("notes", "customer_orders", "orders", "order_items"), "order"))).toEqual(["orders", "order_items", "customer_orders"]);
});

test("puts an exact name first", () => {
  expect(names(findTables(items("orders_archive", "customer_orders", "orders"), "orders"))).toEqual(["orders", "orders_archive", "customer_orders"]);
});

test("puts the shorter name first within a rank", () => {
  expect(names(findTables(items("order_items", "orders"), "order"))).toEqual(["orders", "order_items"]);
});

test("ignores case and surrounding spaces", () => {
  expect(names(findTables(items("notes", "customers"), "  CUST "))).toEqual(["customers"]);
});

test("finds nothing for a blank query or a name nobody has", () => {
  expect(findTables(items("notes"), "")).toEqual([]);
  expect(findTables(items("notes"), "   ")).toEqual([]);
  expect(findTables(items("notes"), "zzz")).toEqual([]);
});
