import { describe, expect, it } from "vitest";
import type { DatabaseEngine } from "@/lib/database/types";
import { identifierValue, isWord, readQualifiedName, tokenize } from "./sqlTokens";

const shape = (engine: DatabaseEngine, sql: string) =>
  tokenize(sql, engine).map((t) => [t.kind, t.text, t.value]);

describe("tokenize", () => {
  it("unquotes identifiers with doubled closing quotes", () => {
    expect(shape("postgresql", '"a""b"')).toEqual([["quoted", '"a""b"', 'a"b']]);
    expect(shape("mysql", "`a``b`")).toEqual([["quoted", "`a``b`", "a`b"]]);
    expect(shape("sqlserver", "[a]]b]")).toEqual([["quoted", "[a]]b]", "a]b"]]);
    expect(shape("sqlite", "[x y]")).toEqual([["quoted", "[x y]", "x y"]]);
  });

  it("treats [ as punctuation where brackets do not quote", () => {
    expect(shape("postgresql", "a[1]").map(([kind]) => kind)).toEqual(["word", "punct", "number", "punct"]);
  });

  it("keeps unterminated identifiers readable while typing", () => {
    expect(shape("postgresql", 'FROM "Sal')).toEqual([
      ["word", "FROM", "FROM"],
      ["quoted", '"Sal', "Sal"],
    ]);
  });

  it("reads dollar-quoted bodies as one string", () => {
    const tokens = tokenize("SELECT $f$ FROM x; $f$, $$ a $$ FROM t", "postgresql");
    expect(tokens.map((t) => t.kind)).toEqual(["word", "string", "punct", "string", "word", "word"]);
    expect(tokens[1].text).toBe("$f$ FROM x; $f$");
  });

  it("skips comments, including MySQL # and executable comments", () => {
    const words = tokenize("SELECT a # c\nFROM /*! hint */ t -- x\n", "mysql").map((t) => t.text);
    expect(words).toEqual(["SELECT", "a", "FROM", "t"]);
  });

  it("reads MySQL double quotes as strings", () => {
    expect(shape("mysql", '"a"')).toEqual([["string", '"a"', '"a"']]);
  });

  it("keeps positions of the source text", () => {
    const sql = "SELECT  [a b]  FROM t";
    for (const token of tokenize(sql, "sqlserver")) expect(sql.slice(token.from, token.to)).toBe(token.text);
  });
});

describe("readQualifiedName", () => {
  it.each<[DatabaseEngine, string, string[]]>([
    ["postgresql", 'FROM "My""Schema" . "T"', ['My"Schema', "T"]],
    ["postgresql", "FROM s /* c */ . -- d\n t", ["s", "t"]],
    ["postgresql", "FROM Public.Orders", ["public", "orders"]],
    ["mysql", "FROM `db` /* c */.`t``x`", ["db", "t`x"]],
    ["sqlserver", "FROM [dbo]./**/[T]]x].[c]", ["dbo", "T]x", "c"]],
    ["sqlite", "FROM main.名前", ["main", "名前"]],
  ])("%s %s", (engine, sql, parts) => {
    const tokens = tokenize(sql, engine);
    expect(readQualifiedName(engine, tokens, 1)?.parts).toEqual(parts);
  });

  it("stops before a non-identifier", () => {
    const tokens = tokenize("FROM s.'x'", "postgresql");
    expect(readQualifiedName("postgresql", tokens, 1)).toEqual({ parts: ["s"], next: 2 });
  });
});

describe("isWord / identifierValue", () => {
  it("matches words case-insensitively and folds PostgreSQL names", () => {
    const [from, quoted] = tokenize('from "From"', "postgresql");
    expect(isWord(from, "SELECT", "FROM")).toBe(true);
    expect(isWord(quoted, "FROM")).toBe(false);
    expect(identifierValue("postgresql", from)).toBe("from");
    expect(identifierValue("postgresql", quoted)).toBe("From");
    expect(identifierValue("mysql", tokenize("Orders", "mysql")[0])).toBe("Orders");
  });
});
