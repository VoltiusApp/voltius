import { describe, expect, it } from "vitest";
import { keywordsAt } from "./keywordCompletion";

const KEYWORDS = [
  "NAME", "NAMESPACE", "NATURAL", "SELECT", "SET", "DISCONNECT", "DYNAMIC_FUNCTION_CODE", "DESC",
  "DISTINCT", "DELETE", "INTEGER",
];
const labels = (before: string, explicit = false) =>
  keywordsAt(before, KEYWORDS, explicit)?.options.map((k) => k.label) ?? null;

describe("keywordsAt", () => {
  it("offers only keywords that start with the typed word", () => {
    expect(labels("select * from t where x = 1 and na")).toEqual(["NAME", "NAMESPACE", "NATURAL"]);
  });

  it("puts everyday keywords before rare ones", () => {
    expect(labels("select * from t order by x d")).toEqual(["DELETE", "DESC", "DISTINCT", "DISCONNECT", "DYNAMIC_FUNCTION_CODE"]);
  });

  it("offers nothing after a qualifier dot", () => {
    expect(labels("select c.na")).toBeNull();
    expect(labels("select c.", true)).toBeNull();
  });

  it("offers nothing while an alias is being named", () => {
    expect(labels("select pg_sleep(30), 1 as done")).toBeNull();
    expect(labels("select * from shop.customers AS cu")).toBeNull();
  });

  it("still completes after AS where a type or a query follows", () => {
    expect(labels("select cast(total as inte")).toEqual(["INTEGER"]);
    expect(labels("create view v as sel")).toEqual(["SELECT"]);
    expect(labels("select 1; create table t as sel")).toEqual(["SELECT"]);
  });

  it("offers nothing before the first letter unless asked explicitly", () => {
    expect(labels("select ")).toBeNull();
    expect(labels("select 12")).toBeNull();
    expect(labels("select ", true)).toEqual(["DELETE", "DESC", "DISTINCT", "SELECT", "SET"]);
  });

  it("matches case-insensitively and reports where the word starts", () => {
    expect(labels("sel")).toEqual(["SELECT"]);
    expect(keywordsAt("update t se", KEYWORDS)?.start).toBe("update t ".length);
    expect(keywordsAt("update t ", KEYWORDS, true)?.start).toBe("update t ".length);
  });
});
