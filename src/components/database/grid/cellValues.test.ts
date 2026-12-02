import { describe, expect, it } from "vitest";
import {
  booleanCell,
  booleanOf,
  editorKind,
  enumOptions,
  hexDump,
  parseHex,
  parseInput,
  reformatJson,
  valueKind,
} from "./cellValues";
import { DEFAULT_VALUE } from "./pendingChanges";

describe("valueKind", () => {
  it.each([
    ["integer", "postgresql", "integer"],
    ["bigint unsigned", "mysql", "integer"],
    ["numeric(12,2)", "postgresql", "decimal"],
    ["double precision", "postgresql", "decimal"],
    ["boolean", "postgresql", "boolean"],
    ["bit", "sqlserver", "boolean"],
    ["bit(1)", "mysql", "boolean"],
    ["tinyint(1)", "mariadb", "boolean"],
    ["bit(8)", "postgresql", "text"],
    ["timestamp with time zone", "postgresql", "datetime"],
    ["datetime2(7)", "sqlserver", "datetime"],
    ["date", "mysql", "date"],
    ["jsonb", "postgresql", "json"],
    ["bytea", "postgresql", "binary"],
    ["varbinary(max)", "sqlserver", "binary"],
    ["uniqueidentifier", "sqlserver", "uuid"],
    ["enum('a','b')", "mysql", "enum"],
    ["text", "postgresql", "longtext"],
    ["nvarchar(max)", "sqlserver", "longtext"],
    ["varchar(40)", "mysql", "text"],
    ["UNSIGNED BIG INT", "sqlite", "integer"],
    ["integer[]", "postgresql", "text"],
  ] as const)("%s on %s is %s", (type, engine, kind) => {
    expect(valueKind(type, engine)).toBe(kind);
  });
});

describe("booleans", () => {
  it("reads driver representations", () => {
    expect(["t", "TRUE", "1", 1n, true, "yes"].map((v) => booleanOf(v))).toEqual([true, true, true, true, true, true]);
    expect(["f", "false", "0", 0n, false].map((v) => booleanOf(v))).toEqual([false, false, false, false, false]);
    expect(booleanOf("maybe")).toBeNull();
    expect(booleanOf(null)).toBeNull();
  });

  it("writes the engine's representation but keeps an unchanged original", () => {
    expect(booleanCell(true, "postgresql")).toBe("true");
    expect(booleanCell(false, "mysql")).toBe(0n);
    expect(booleanCell(true, "postgresql", "t")).toBe("t");
    expect(booleanCell(false, "sqlserver", "1")).toBe(0n);
  });
});

describe("parseInput", () => {
  it("parses integers as bigint and rejects other text", () => {
    expect(parseInput(" 42 ", "integer", "postgresql")).toEqual({ ok: true, value: 42n });
    expect(parseInput("9007199254740993", "integer", "mysql")).toEqual({ ok: true, value: 9007199254740993n });
    expect(parseInput("4.2", "integer", "mysql")).toEqual({ ok: false, error: "integer" });
  });

  it("keeps decimals as text unless the loaded value was a JS number", () => {
    expect(parseInput("12.50", "decimal", "postgresql")).toEqual({ ok: true, value: "12.50" });
    expect(parseInput("1e3", "decimal", "sqlite", 2.5)).toEqual({ ok: true, value: 1000 });
    expect(parseInput("abc", "decimal", "postgresql")).toEqual({ ok: false, error: "number" });
  });

  it("maps empty and NULL text to NULL only for non-text columns", () => {
    expect(parseInput("", "integer", "postgresql")).toEqual({ ok: true, value: null });
    expect(parseInput("NULL", "date", "postgresql")).toEqual({ ok: true, value: null });
    expect(parseInput("", "text", "postgresql")).toEqual({ ok: true, value: "" });
    expect(parseInput("NULL", "longtext", "postgresql")).toEqual({ ok: true, value: "NULL" });
  });

  it("rejects NULL for NOT NULL columns", () => {
    expect(parseInput("", "integer", "postgresql", 1n, false)).toEqual({ ok: false, error: "required" });
    expect(parseInput("", "text", "postgresql", "a", false)).toEqual({ ok: true, value: "" });
  });

  it("keeps JSON text exact (big integers, spelling) and only compacts whitespace", () => {
    const big = '{ "id": 12345678901234567890, "n": 1.0, "s": "a, b: {c}" }';
    expect(parseInput(big, "json", "postgresql", "{}")).toEqual({
      ok: true,
      value: '{"id":12345678901234567890,"n":1.0,"s":"a, b: {c}"}',
    });
    // A multi-line stored value keeps the user's layout.
    const pretty = `{\n  "a": 1\n}`;
    expect(parseInput(` ${pretty} `, "json", "postgresql", `{\n  "a": 0\n}`)).toEqual({ ok: true, value: pretty });
    expect(reformatJson('{"a":[1,{"b":[]}],"c":"x\\"y, {z}"}', 2)).toBe(
      ["{", '  "a": [', "    1,", "    {", '      "b": []', "    }", "  ],", '  "c": "x\\"y, {z}"', "}"].join("\n"),
    );
    expect(reformatJson(`{\n "a" : [ 1 , 2 ] }`, null)).toBe('{"a":[1,2]}');
  });

  it("validates JSON, UUIDs, booleans and hex", () => {
    expect(parseInput('{ "a": [1, 2] }', "json", "postgresql")).toEqual({ ok: true, value: '{"a":[1,2]}' });
    expect(parseInput("{oops", "json", "postgresql")).toEqual({ ok: false, error: "json" });
    expect(parseInput("123e4567-e89b-12d3-a456-426614174000", "uuid", "postgresql").ok).toBe(true);
    expect(parseInput("nope", "uuid", "postgresql")).toEqual({ ok: false, error: "uuid" });
    expect(parseInput("yes", "boolean", "mysql")).toEqual({ ok: true, value: 1n });
    expect(parseInput("perhaps", "boolean", "mysql")).toEqual({ ok: false, error: "boolean" });
    expect(parseInput("0xCAFE", "binary", "sqlite")).toEqual({ ok: true, value: new Uint8Array([0xca, 0xfe]) });
  });

  it("keeps integers typed for untyped SQLite columns that held integers", () => {
    expect(parseInput("7", "text", "sqlite", 5n)).toEqual({ ok: true, value: 7n });
    expect(parseInput("seven", "text", "sqlite", 5n)).toEqual({ ok: true, value: "seven" });
  });
});

describe("hex and enums", () => {
  it("parses the usual hex spellings", () => {
    expect(parseHex("X'00ff'")).toEqual(new Uint8Array([0, 255]));
    expect(parseHex("\\x0a 0b")).toEqual(new Uint8Array([10, 11]));
    expect(parseHex("abc")).toBeNull();
    expect(parseHex("zz")).toBeNull();
  });

  it("dumps bytes with offsets and ASCII", () => {
    expect(hexDump(new TextEncoder().encode("Hi!"))).toBe("00000000  48 69 21" + " ".repeat(39) + "  Hi!");
  });

  it("lists enum options with escaped quotes", () => {
    expect(enumOptions("enum('small','it''s big')")).toEqual(["small", "it's big"]);
    expect(enumOptions("varchar(10)")).toEqual([]);
  });
});

describe("editorKind", () => {
  it("chooses an editor per type and value", () => {
    expect(editorKind("boolean", "t")).toBe("boolean");
    expect(editorKind("json", "{}")).toBe("json");
    expect(editorKind("binary", null)).toBe("binary");
    expect(editorKind("text", "line\nbreak")).toBe("multiline");
    expect(editorKind("longtext", "short")).toBe("inline");
    expect(editorKind("text", "x".repeat(200))).toBe("multiline");
    expect(editorKind("integer", DEFAULT_VALUE)).toBe("inline");
  });
});
