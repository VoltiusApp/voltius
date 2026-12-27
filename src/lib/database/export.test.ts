import { describe, expect, it } from "vitest";
import type { DbColumn, DbValue } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import {
  AGENT_EXPORT_FORMATS, RESULT_EXPORT_FORMATS, exportFileName, formatResults, hasBytePreviews, isBackendResultFormat, jsonValue, sqlLiteral, uniqueKeys,
  type TextResultFormat,
} from "./export";

const text = (v: string): DbValue => ({ t: "text", v });
const NULL: DbValue = { t: "null" };
const col = (name: string): DbColumn => ({ name, type_name: "" });

const columns = [col("id"), col("note"), col("raw")];
const rows: DbValue[][] = [
  [{ t: "int", v: 1 }, text('a,b\n"c"'), { t: "bytes", v: { len: 2, hex: "beef" } }],
  [NULL, text(""), NULL],
  [{ t: "float", v: 1.5 }, text("it's é|ü\\ 🙂"), { t: "bool", v: true }],
];

const format = (f: TextResultFormat, engine: DatabaseEngine = "postgres") =>
  formatResults(f, { engine, table: '"orders"', columns, rows });

describe("formatResults", () => {
  it("writes RFC 4180 CSV with CRLF rows, quoting only when needed, and tells NULL from an empty string", () => {
    expect(format("csv")).toBe(
      'id,note,raw\r\n1,"a,b\n""c""",0xbeef\r\n,"",\r\n1.5,it\'s é|ü\\ 🙂,true\r\n',
    );
  });

  it("writes TSV through the clipboard's TSV writer", () => {
    expect(format("tsv")).toBe('id\tnote\traw\n1\t"a,b\n""c"""\t0xbeef\n\t\t\n1.5\tit\'s é|ü\\ 🙂\ttrue\n');
  });

  it("writes JSON objects keyed by column with native types and null", () => {
    expect(JSON.parse(format("json"))).toEqual([
      { id: 1, note: 'a,b\n"c"', raw: "0xbeef" },
      { id: null, note: "", raw: null },
      { id: 1.5, note: "it's é|ü\\ 🙂", raw: true },
    ]);
  });

  it("writes one JSON object per NDJSON line, newlines escaped", () => {
    const lines = format("ndjson").split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe("");
    expect(lines.slice(0, 3).map((l) => JSON.parse(l))).toEqual(JSON.parse(format("json")));
    expect(lines[0]).toBe('{"id":1,"note":"a,b\\n\\"c\\"","raw":"0xbeef"}');
  });

  it("writes one INSERT per row with the engine's quoting and literal escaping", () => {
    expect(format("sql")).toBe(
      `INSERT INTO "orders" ("id", "note", "raw") VALUES (1, 'a,b\n"c"', '\\xbeef'::bytea);\n`
      + `INSERT INTO "orders" ("id", "note", "raw") VALUES (NULL, '', NULL);\n`
      + `INSERT INTO "orders" ("id", "note", "raw") VALUES (1.5, 'it''s é|ü\\ 🙂', TRUE);\n`,
    );
    const mysql = formatResults("sql", { engine: "mysql", table: "`orders`", columns, rows });
    expect(mysql).toContain("INSERT INTO `orders` (`id`, `note`, `raw`) VALUES (1, 'a,b\n\"c\"', X'beef');");
    expect(mysql).toContain("VALUES (1.5, 'it''s é|ü\\\\ 🙂', TRUE);");
  });

  it("writes a Markdown table with pipes and backslashes escaped, newlines as <br> and NULL spelled out", () => {
    expect(format("markdown")).toBe(
      "| id | note | raw |\n| --- | --- | --- |\n"
      + '| 1 | a,b<br>"c" | 0xbeef |\n'
      + "| NULL |  | NULL |\n"
      + "| 1.5 | it's é\\|ü\\\\ 🙂 | true |\n",
    );
  });

  it("keeps a backslash before a pipe from ending the Markdown cell", () => {
    const row = formatResults("markdown", { engine: "sqlite", table: '"t"', columns: [col("a")], rows: [[text("a\\|b")]] });
    expect(row.split("\n")[2]).toBe("| a\\\\\\|b |");
  });

  it("writes only the header for an empty result", () => {
    const empty = (f: TextResultFormat) => formatResults(f, { engine: "sqlite", table: '"t"', columns: [col("a")], rows: [] });
    expect(empty("csv")).toBe("a\r\n");
    expect(empty("json")).toBe("[]\n");
    expect(empty("ndjson")).toBe("");
    expect(empty("sql")).toBe("");
  });

  it("names a file for every format", () => {
    expect(RESULT_EXPORT_FORMATS.map((f) => exportFileName("orders", f))).toEqual([
      "orders.csv", "orders.tsv", "orders.json", "orders.ndjson", "orders.sql", "orders.md", "orders.xlsx", "orders.html",
    ]);
    expect(exportFileName("t", "xlsx")).toBe("t.xlsx");
  });

  it("offers Excel and HTML for results but keeps them away from agents, which get the content inline", () => {
    expect(RESULT_EXPORT_FORMATS).toEqual(expect.arrayContaining(["xlsx", "html"]));
    expect(AGENT_EXPORT_FORMATS).not.toContain("xlsx");
    expect(AGENT_EXPORT_FORMATS).not.toContain("html");
    expect(RESULT_EXPORT_FORMATS.filter(isBackendResultFormat)).toEqual(["xlsx", "html"]);
  });
});

describe("sqlLiteral", () => {
  it("escapes strings per engine", () => {
    expect(sqlLiteral("postgres", text("a'b\\c"))).toBe("'a''b\\c'");
    expect(sqlLiteral("mariadb", text("a'b\\c"))).toBe("'a''b\\\\c'");
    expect(sqlLiteral("mssql", text("日本'"))).toBe("N'日本'''");
    expect(sqlLiteral("sqlite", text("x"))).toBe("'x'");
  });

  it("writes booleans and bytes the way each engine reads them", () => {
    const yes: DbValue = { t: "bool", v: true };
    const no: DbValue = { t: "bool", v: false };
    expect([sqlLiteral("postgres", yes), sqlLiteral("mysql", no), sqlLiteral("mssql", yes), sqlLiteral("sqlite", no)])
      .toEqual(["TRUE", "FALSE", "1", "0"]);
    const bytes: DbValue = { t: "bytes", v: { len: 1, hex: "0a" } };
    expect([sqlLiteral("postgres", bytes), sqlLiteral("mssql", bytes), sqlLiteral("sqlite", bytes)])
      .toEqual(["'\\x0a'::bytea", "0x0a", "X'0a'"]);
  });

  it("quotes a non-finite float instead of writing a bare word", () => {
    expect(sqlLiteral("postgres", { t: "float", v: Number.NaN })).toBe("'NaN'");
  });
});

describe("non-finite floats", () => {
  const specials: DbValue[] = [{ t: "float", v: Number.NaN }, { t: "float", v: Infinity }, { t: "float", v: -Infinity }];
  const source = { engine: "postgres" as const, table: "", columns: [col("a"), col("b"), col("c")], rows: [specials] };

  it("writes NaN and the infinities by name in JSON and NDJSON, as the backend's export does", () => {
    expect(specials.map(jsonValue)).toEqual(["NaN", "Infinity", "-Infinity"]);
    expect(formatResults("ndjson", source)).toBe('{"a":"NaN","b":"Infinity","c":"-Infinity"}\n');
    expect(JSON.parse(formatResults("json", source))).toEqual([{ a: "NaN", b: "Infinity", c: "-Infinity" }]);
  });
});

describe("export helpers", () => {
  it("suffixes repeated column names so no JSON value is lost", () => {
    expect(uniqueKeys([col("id"), col("id"), col("name"), col("id")])).toEqual(["id", "id_2", "name", "id_3"]);
    const joined = formatResults("json", { engine: "postgres", table: "", columns: [col("id"), col("id")], rows: [[{ t: "int", v: 1 }, { t: "int", v: 2 }]] });
    expect(JSON.parse(joined)).toEqual([{ id: 1, id_2: 2 }]);
  });

  it("spots byte values that only hold a preview", () => {
    expect(hasBytePreviews(rows)).toBe(false);
    expect(hasBytePreviews([[{ t: "bytes", v: { len: 900, hex: "beef" } }]])).toBe(true);
  });
});
