import { expect, test } from "vitest";
import { paletteScore, rankPalette, type PaletteItem } from "./paletteModel";

const item = (id: string, group: PaletteItem["group"], label: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({
  id, group, label, icon: "lucide:x", run: () => undefined, ...extra,
});

const items: PaletteItem[] = [
  item("a1", "actions", "New query", { keywords: ["editor", "sql"] }),
  item("a2", "actions", "Server monitor", { keywords: ["processes"] }),
  item("t1", "tabs", "orders", { detail: "public · table" }),
  item("t2", "tabs", "Query 1"),
  item("s1", "saved", "Monthly report"),
  item("o1", "objects", "customer_orders", { prefiltered: true }),
];

test("an empty query keeps every item in group order", () => {
  expect(rankPalette(items, "").map((i) => i.id)).toEqual(["t1", "t2", "o1", "s1", "a1", "a2"]);
});

test("filters by label, detail and keywords and ranks prefix matches first", () => {
  expect(rankPalette(items, "query").map((i) => i.id)).toEqual(["t2", "o1", "a1"]);
  expect(rankPalette(items, "processes").map((i) => i.id)).toEqual(["o1", "a2"]);
  expect(rankPalette(items, "public").map((i) => i.id)).toEqual(["t1", "o1"]);
});

test("every word must match and accents are ignored", () => {
  expect(paletteScore(item("x", "actions", "Server monitor"), "serv mon")).toBeGreaterThan(0);
  expect(paletteScore(item("x", "actions", "Server monitor"), "serv xyz")).toBe(0);
  expect(paletteScore(item("x", "saved", "Übersicht"), "uber")).toBeGreaterThan(0);
});

test("prefix beats word start beats substring", () => {
  const ranked = rankPalette(
    [
      item("sub", "actions", "Recordset"),
      item("word", "actions", "Copy.orders"),
      item("prefix", "actions", "orders report"),
    ],
    "ord",
  );
  expect(ranked.map((i) => i.id)).toEqual(["prefix", "word", "sub"]);
});

test("caps each group", () => {
  const many = Array.from({ length: 5 }, (_, i) => item("q" + i, "saved", "Query " + i));
  expect(rankPalette(many, "query", 3)).toHaveLength(3);
});
