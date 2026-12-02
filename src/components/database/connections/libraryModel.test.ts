import { describe, expect, test } from "vitest";
import type { SavedConnection } from "@/lib/database/profiles";
import { EMPTY_META, type LibraryMeta } from "./meta";
import {
  buildEntries,
  filterEntries,
  folderNames,
  groupByFolder,
  RECENT_SECTION_MIN,
  recentEntries,
  showsRecentSection,
  sortEntries,
  tagSummary,
  type Labels,
} from "./libraryModel";

const scope = '["personal"]';
function row(
  id: string,
  name: string,
  meta: Partial<LibraryMeta> = {},
  engine: "postgresql" | "mysql" = "postgresql",
): SavedConnection {
  return {
    scope,
    id,
    revision: 1,
    name,
    profile: { engine, host: id + ".db", port: 5432, database: id + "_db", user: "app" },
    sshHost: "",
    identityId: null,
    sqliteFile: null,
    hasPassword: true,
    hasClientKey: false,
    meta: { ...EMPTY_META, ...meta },
  };
}

const labels: Labels = {
  engine: (r) => (r.profile.engine === "mysql" ? "MySQL" : "PostgreSQL"),
  environment: (m) => (m.environment === "production" ? "Production" : ""),
  scope: () => "Personal",
};

const rows = [
  row("a", "Billing", { folder: "ACME", tags: ["eu", "billing"], environment: "production" }),
  row("b", "analytics", { folder: "", tags: ["eu"] }, "mysql"),
  row("c", "Zeta", { folder: "ACME" }),
  row("d", "Old entry"),
];

describe("library model", () => {
  const recent = [
    { key: JSON.stringify([scope, "c"]), at: 300 },
    { key: JSON.stringify([scope, "a"]), at: 100 },
  ];
  const entries = buildEntries(rows, labels, recent);

  test("search matches name, engine, host, folder, tags and environment", () => {
    const names = (q: string) => filterEntries(entries, q, []).map((e) => e.row.name);
    expect(names("bill")).toEqual(["Billing"]);
    expect(names("mysql")).toEqual(["analytics"]);
    expect(names("acme")).toEqual(["Billing", "Zeta"]);
    expect(names("eu")).toEqual(["Billing", "analytics"]);
    expect(names("production")).toEqual(["Billing"]);
    expect(names("c.db")).toEqual(["Zeta"]);
    expect(names("acme eu")).toEqual(["Billing"]);
  });

  test("tag filter requires every chosen tag", () => {
    expect(filterEntries(entries, "", ["eu", "billing"]).map((e) => e.row.id)).toEqual(["a"]);
  });

  test("groups put named folders first and profiles without a folder last", () => {
    const groups = groupByFolder(sortEntries(entries, "name-asc"));
    expect(groups.map((g) => [g.folder, g.entries.map((e) => e.row.id)])).toEqual([
      ["ACME", ["a", "c"]],
      ["", ["b", "d"]],
    ]);
  });

  test("the recent section only appears once the library is longer than one screen", () => {
    // A short library is fully in view; a recent section would only repeat it.
    expect(showsRecentSection(entries, false)).toBe(false);
    const long = Array.from({ length: RECENT_SECTION_MIN }, () => entries[0]);
    expect(showsRecentSection(long, false)).toBe(true);
    expect(showsRecentSection(long, true)).toBe(false);
  });

  test("recent lists the last opened profiles first", () => {
    expect(recentEntries(entries).map((e) => e.row.id)).toEqual(["c", "a"]);
    expect(sortEntries(entries, "newest").map((e) => e.row.id)).toEqual(["c", "a", "b", "d"]);
    expect(sortEntries(entries, "name-desc").map((e) => e.row.id)).toEqual(["c", "d", "a", "b"]);
  });

  test("tags and folders are collected for filters and suggestions", () => {
    expect(tagSummary(entries)).toEqual({ tags: ["billing", "eu"], counts: { eu: 2, billing: 1 } });
    expect(folderNames(rows)).toEqual(["ACME"]);
  });
});
