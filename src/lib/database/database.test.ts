import { describe, expect, it } from "vitest";
import type { DbColumn, DbValue } from "@/services/database";
import { cellText, columnKind, columnWidths, typeFamily } from "./values";
import { cardTitle, filterRows, matchRanges, toTsv } from "./results";
import { defaultSchemaOf, quoteIdent, sqlNamespace, statementAt, tableSelectSql } from "./sql";

const text = (v: string): DbValue => ({ t: "text", v });
const int = (v: number): DbValue => ({ t: "int", v });
const NULL: DbValue = { t: "null" };
const col = (name: string, type_name = ""): DbColumn => ({ name, type_name });

describe("cellText", () => {
  it("renders each value kind", () => {
    expect(cellText(NULL)).toBe("");
    expect(cellText({ t: "bool", v: false })).toBe("false");
    expect(cellText(int(42))).toBe("42");
    expect(cellText({ t: "float", v: 1.5 })).toBe("1.5");
    expect(cellText(text("ana"))).toBe("ana");
  });

  it("marks a byte preview shorter than the value", () => {
    expect(cellText({ t: "bytes", v: { len: 2, hex: "beef" } })).toBe("0xbeef");
    expect(cellText({ t: "bytes", v: { len: 900, hex: "beef" } })).toBe("0xbeef…");
  });
});

describe("typeFamily", () => {
  it("groups declared types across engines", () => {
    expect(["int4", "BIGINT UNSIGNED", "integer", "numeric(10,2)", "money"].map(typeFamily)).toEqual(Array(5).fill("number"));
    expect(["timestamptz", "datetime2", "interval"].map(typeFamily)).toEqual(["time", "time", "time"]);
    expect(["bool", "bit", "bytea", "varbinary", "jsonb", "uniqueidentifier", "inet"].map(typeFamily))
      .toEqual(["bool", "bool", "binary", "binary", "json", "uuid", "network"]);
    expect(["text", "varchar(255)", "point", ""].map(typeFamily)).toEqual(["text", "text", "text", "text"]);
  });
});

describe("columnKind", () => {
  it("reads numbers from the first non-null value or the declared type", () => {
    expect(columnKind(col("id"), [[NULL], [int(1)]], 0)).toBe("number");
    expect(columnKind(col("total", "numeric"), [[text("12.50")]], 0)).toBe("number");
    expect(columnKind(col("n", "BIGINT UNSIGNED"), [], 0)).toBe("number");
  });

  it("shows booleans monospaced, but not integers stored in a boolean column", () => {
    expect(columnKind(col("paid", "bool"), [[{ t: "bool", v: true }]], 0)).toBe("mono");
    expect(columnKind(col("paid", "BOOLEAN"), [[int(1)]], 0)).toBe("number");
  });

  it("keeps timestamps and bytes monospaced and the rest as text", () => {
    expect(columnKind(col("at", "timestamptz"), [[text("2026-12-01")]], 0)).toBe("mono");
    expect(columnKind(col("span", "interval"), [], 0)).toBe("mono");
    expect(columnKind(col("raw"), [[{ t: "bytes", v: { len: 1, hex: "00" } }]], 0)).toBe("mono");
    expect(columnKind(col("point_name", "text"), [[text("a")]], 0)).toBe("text");
  });
});

describe("columnWidths", () => {
  it("fits the longest sampled value within bounds", () => {
    const measure = (s: string) => s.length * 8;
    const [narrow, wide] = columnWidths([col("a"), col("b")], [[text("x"), text("y".repeat(500))]], ["text", "text"], measure);
    expect(narrow).toBe(64);
    expect(wide).toBe(360);
  });

  it("fits the header name and type", () => {
    const measure = (s: string) => s.length * 10;
    const [, status] = columnWidths([col("id"), col("status_code", "timestamptz")], [[int(1), NULL]], ["number", "mono"], measure);
    expect(status).toBe(110 + 4 + 110 + 16 + 4);
  });

  it("leaves room for the dot before a boolean", () => {
    const measure = (s: string) => s.length * 20;
    const [paid] = columnWidths([col("p", "b")], [[{ t: "bool", v: false }]], ["mono"], measure);
    expect(paid).toBe(100 + 10 + 16 + 4);
  });
});

describe("filterRows", () => {
  const rows = [[int(1042), text("ana@example.com")], [int(1039), text("Bruno")], [NULL, text("x")]];

  it("keeps every row for a blank query", () => {
    expect(filterRows(rows, "  ")).toEqual([0, 1, 2]);
  });

  it("matches any cell case-insensitively and never matches NULL", () => {
    expect(filterRows(rows, "BRU")).toEqual([1]);
    expect(filterRows(rows, "104")).toEqual([0]);
    expect(filterRows(rows, "null")).toEqual([]);
  });
});

describe("matchRanges", () => {
  it("finds every non-overlapping match", () => {
    expect(matchRanges("Ana and ana", "ana")).toEqual([[0, 3], [8, 11]]);
    expect(matchRanges("aaaa", "aa")).toEqual([[0, 2], [2, 4]]);
    expect(matchRanges("text", "")).toEqual([]);
  });
});

describe("toTsv", () => {
  it("writes a header and quotes fields holding tabs, newlines or quotes", () => {
    const tsv = toTsv([col("id"), col("note")], [[int(1), text('a\tb')], [NULL, text('say "hi"')]]);
    expect(tsv).toBe('id\tnote\n1\t"a\tb"\n\t"say ""hi"""');
  });
});

describe("cardTitle", () => {
  const LABELS = { null: "NULL", default: "DEFAULT" };
  it("joins the first two cells and labels NULL", () => {
    expect(cardTitle([int(1042), text("pending"), text("ana@example.com")], LABELS)).toBe("1042 · pending");
    expect(cardTitle([NULL, text("x")], LABELS)).toBe("NULL · x");
    expect(cardTitle([NULL, text("x")], LABELS, new Set([0]))).toBe("DEFAULT · x");
  });

  it("uses the lone cell of a one-column row", () => {
    expect(cardTitle([text("only")], LABELS)).toBe("only");
  });
});

describe("quoteIdent", () => {
  it("doubles the closing quote of each engine", () => {
    expect(quoteIdent("postgres", 'we"ird')).toBe('"we""ird"');
    expect(quoteIdent("mysql", "a`b")).toBe("`a``b`");
    expect(quoteIdent("mssql", "a]b")).toBe("[a]]b]");
  });
});

describe("tableSelectSql", () => {
  it("uses LIMIT or TOP per engine and always names the schema it was opened from", () => {
    expect(tableSelectSql("postgres", { schema: "public", table: "orders" }, 100)).toBe('SELECT * FROM "public"."orders" LIMIT 100;');
    expect(tableSelectSql("mariadb", { schema: "events", table: "hits" }, 1000)).toBe("SELECT * FROM `events`.`hits` LIMIT 1000;");
    expect(tableSelectSql("mssql", { schema: "dbo", table: "Invoices" }, 100)).toBe("SELECT TOP 100 * FROM [dbo].[Invoices];");
    expect(tableSelectSql("sqlite", { schema: "main", table: "t" }, 10)).toBe('SELECT * FROM "t" LIMIT 10;');
  });

  it("orders by the tab's sort", () => {
    const desc = { column: "name", descending: true };
    expect(tableSelectSql("postgres", { schema: "public", table: "t" }, 1000, desc)).toBe('SELECT * FROM "public"."t" ORDER BY "name" DESC LIMIT 1000;');
    expect(tableSelectSql("mssql", { schema: "dbo", table: "t" }, 1000, desc)).toBe("SELECT TOP 1000 * FROM [dbo].[t] ORDER BY [name] DESC;");
    expect(tableSelectSql("mysql", { schema: "s", table: "t" }, 5, { column: "id", descending: false })).toBe("SELECT * FROM `s`.`t` ORDER BY `id` LIMIT 5;");
  });
});

describe("statementAt", () => {
  const ranges: [number, number][] = [[0, 8], [10, 18], [30, 40]];

  it("picks the statement holding the cursor, its ends included", () => {
    expect(statementAt(ranges, 0)).toEqual([0, 8]);
    expect(statementAt(ranges, 8)).toEqual([0, 8]);
    expect(statementAt(ranges, 12)).toEqual([10, 18]);
  });

  it("falls back to the statement before the cursor, else the first after it", () => {
    expect(statementAt(ranges, 25)).toEqual([10, 18]);
    expect(statementAt(ranges, 99)).toEqual([30, 40]);
    expect(statementAt([[5, 9]], 0)).toEqual([5, 9]);
    expect(statementAt([], 3)).toBeNull();
  });
});

describe("schema completion", () => {
  const tree = {
    schemas: [
      { name: "audit", tables: [] },
      { name: "public", tables: [{ name: "orders", kind: "table" as const, columns: [{ name: "id", type_name: "bigint", nullable: false, primary_key: true, foreign_key: false, generated: false, comparable: true }] }] },
    ],
  };

  it("nests schema → table → columns", () => {
    expect(sqlNamespace(tree)).toEqual({ audit: {}, public: { orders: ["id"] } });
    expect(sqlNamespace(null)).toEqual({});
  });

  it("prefers the engine's default schema", () => {
    expect(defaultSchemaOf("postgres", tree)).toBe("public");
    expect(defaultSchemaOf("mysql", tree)).toBe("audit");
    expect(defaultSchemaOf("postgres", null)).toBeUndefined();
  });
});
