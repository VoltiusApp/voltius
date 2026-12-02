import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 as zlibCrc32 } from "node:zlib";
import {
  cellText,
  clipboardText,
  exportFormats,
  extensionFor,
  insertStatements,
  parseClipboardTable,
  parseDelimited,
  serialize,
} from "../../src/lib/database/exporters.ts";
import { columnName, crc32, sheetName, xmlText } from "../../src/lib/database/xlsx.ts";
import { importTypedRows } from "../../src/lib/database/typedImport.ts";

const input = {
  columns: ["id", "name", "data", "ok", "score"],
  rows: [
    [1n, "=SUM(A1)", new Uint8Array([0, 255]), true, 1.5],
    [9007199254740993n, 'say "hi",\nbye', null, false, Number.NaN],
    [-2n, "", new Uint8Array([]), null, -0.25],
  ],
  engine: "postgresql",
  table: { schema: "public", name: "t" },
};

/** Reads a stored ZIP: returns {name: Uint8Array} after checking every header and CRC. */
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  assert.equal(view.getUint32(eocd, true), 0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  const size = view.getUint32(eocd + 12, true);
  const start = view.getUint32(eocd + 16, true);
  assert.equal(start + size, eocd);
  const files = {};
  let at = start;
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const crc = view.getUint32(at + 16, true);
    const length = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    assert.equal(view.getUint32(local, true), 0x04034b50);
    assert.equal(view.getUint16(local + 8, true), 0, "stored");
    assert.equal(view.getUint32(local + 14, true), crc);
    const data = bytes.subarray(local + 30 + nameLength, local + 30 + nameLength + length);
    assert.equal(crc, zlibCrc32(data) >>> 0, name);
    files[name] = decoder.decode(data);
    at += 46 + nameLength;
  }
  return files;
}

test("extensions cover every format", () => {
  assert.deepEqual(exportFormats.map(extensionFor), ["csv", "tsv", "json", "ndjson", "sql", "md", "html", "xlsx"]);
});

test("CSV quotes text, keeps NULL empty and neutralizes formulas", () => {
  const csv = serialize("csv", input);
  assert.equal(
    csv,
    '"id","name","data","ok","score"\r\n' +
      '1,"\'=SUM(A1)","00ff",true,1.5\r\n' +
      '9007199254740993,"say ""hi"",\nbye",,false,NaN\r\n' +
      '-2,"","",,-0.25\r\n',
  );
  const header = serialize("csv", { ...input, columns: ["@x", " -y"], rows: [] });
  assert.equal(header, '"\'@x","\' -y"\r\n');
});

test("TSV export quotes only when needed and neutralizes formulas", () => {
  const tsv = serialize("tsv", { ...input, rows: [["a\tb", "+1", "\tx"], ["plain", "-", "ok"]], columns: ["a", "b", "c"] });
  assert.equal(tsv, 'a\tb\tc\r\n"a\tb"\t\'+1\t"\'\tx"\r\nplain\t\'-\tok\r\n');
});

test("clipboard text keeps exact values; TSV has no header", () => {
  assert.equal(clipboardText("tsv", input).split("\n")[0], "1\t=SUM(A1)\t00ff\ttrue\t1.5");
  assert.equal(clipboardText("csv", { ...input, rows: [[1n, "a,b"]] , columns: ["n", "s"] }), 'n,s\n1,"a,b"');
  assert.deepEqual(JSON.parse(clipboardText("json", { ...input, rows: [[1n, "x", null, true, 2]] })), [
    { id: 1, name: "x", data: null, ok: true, score: 2 },
  ]);
  assert.equal(
    clipboardText("sql", { ...input, rows: [[1n, "it's", new Uint8Array([1]), true, 2]] }),
    "INSERT INTO \"public\".\"t\" (\"id\", \"name\", \"data\", \"ok\", \"score\") VALUES (1, 'it''s', decode('01','hex'), TRUE, 2);",
  );
  assert.match(clipboardText("markdown", input), /^\| id \| name \|/);
});

test("JSON export uses plain values, unique keys and lossless big integers", () => {
  const json = JSON.parse(serialize("json", { ...input, columns: ["id", "id", "data", "ok", "score"] }));
  assert.deepEqual(json[0], { id: 1, id_2: "=SUM(A1)", data: "AP8=", ok: true, score: 1.5 });
  assert.equal(json[1].id, "9007199254740993");
  assert.equal(json[1].score, "NaN");
  assert.deepEqual(JSON.parse(serialize("json", { ...input, columns: [], rows: [[1n, null]] })), [[1, null]]);
});

test("NDJSON export round-trips through the typed importer", () => {
  // typedImport rejects non-finite reals, so this round trip uses finite numbers.
  const text = serialize("ndjson", { ...input, rows: input.rows.map((row) => row.map((v) => (Number.isNaN(v) ? 2 : v))) });
  const table = { columns: input.columns.map((name) => ({ name, writable: true })) };
  const edits = importTypedRows(text, table, false);
  assert.equal(edits.length, 3);
  assert.equal(edits[1].values.get(0), 9007199254740993n);
  assert.deepEqual(edits[0].values.get(2), new Uint8Array([0, 255]));
  assert.equal(edits[1].values.get(2), null);
  assert.equal(edits[2].values.get(1), "");
});

test("SQL export uses insertScript literals per engine", () => {
  const rows = { ...input, rows: [[1n, "a\\b", null, false, 1]] };
  assert.equal(
    serialize("sql", { ...rows, engine: "mysql", table: undefined }),
    "INSERT INTO `result` (`id`, `name`, `data`, `ok`, `score`) VALUES (1, CONVERT(X'615c62' USING utf8mb4), NULL, 0, 1);\n",
  );
  assert.match(serialize("sql", { ...rows, engine: "sqlserver" }), /VALUES \(1, N'a\\b', NULL, 0, 1\);/);
  assert.match(serialize("sql", { ...rows, engine: "postgresql" }), /E'a\\\\b'/);
  assert.equal(serialize("sql", { ...input, rows: [] }), "");
  assert.deepEqual(insertStatements("sqlite", '"t"', ["a", ""], [[1n, "x"], [2n, null], [3n, "y"]], 2), [
    "INSERT INTO \"t\" (\"a\", \"column2\") VALUES\n  (1, 'x'),\n  (2, NULL);",
    "INSERT INTO \"t\" (\"a\", \"column2\") VALUES (3, 'y');",
  ]);
  assert.match(serialize("sql", { ...input, rows: [[Number.POSITIVE_INFINITY]] , columns: ["f"] }), /VALUES \('Infinity'\);/);
});

test("Markdown and HTML escape their syntax", () => {
  const md = serialize("markdown", { ...input, columns: ["a|b", "n"], rows: [["x|y\nz", 1n], [null, 2n]] });
  assert.equal(md, "| a\\|b | n |\n| --- | ---: |\n| x\\|y<br>z | 1 |\n| NULL | 2 |\n");
  assert.equal(serialize("markdown", { ...input, columns: [], rows: [] }), "\n");
  const html = serialize("html", { ...input, columns: ["<b>"], rows: [["a & <i>'"], [null], [5n]] });
  assert.match(html, /<th>&lt;b&gt;<\/th>/);
  assert.match(html, /<td>a &amp; &lt;i&gt;&#39;<\/td>/);
  assert.match(html, /<td class="null">NULL<\/td>/);
  assert.match(html, /<td class="n">5<\/td>/);
  assert.match(html, /^<!DOCTYPE html>/);
});

test("XLSX is a valid stored ZIP with typed cells and quote-prefixed formulas", () => {
  const bytes = serialize("xlsx", input);
  assert.ok(bytes instanceof Uint8Array);
  const files = unzip(bytes);
  assert.deepEqual(Object.keys(files).sort(), [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/_rels/workbook.xml.rels",
    "xl/styles.xml",
    "xl/workbook.xml",
    "xl/worksheets/sheet1.xml",
  ]);
  const sheet = files["xl/worksheets/sheet1.xml"];
  assert.match(sheet, /<dimension ref="A1:E4"\/>/);
  assert.match(sheet, /<c r="A1" t="inlineStr" s="1"><is><t>id<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="A2"><v>1<\/v><\/c>/);
  assert.match(sheet, /<c r="B2" t="inlineStr" s="2"><is><t>=SUM\(A1\)<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="C2" t="inlineStr"><is><t>00ff<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="D2" t="b"><v>1<\/v><\/c>/);
  assert.match(sheet, /<c r="A3" t="inlineStr"><is><t>9007199254740993<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="B3" t="inlineStr"><is><t xml:space="preserve">say &quot;hi&quot;,\nbye<\/t><\/is><\/c>/);
  assert.doesNotMatch(sheet, /r="C3"/);
  assert.match(sheet, /<c r="E4"><v>-0.25<\/v><\/c>/);
  assert.match(files["xl/workbook.xml"], /<sheet name="t" sheetId="1"/);
  assert.match(files["xl/styles.xml"], /quotePrefix="1"/);
  // Deterministic output.
  assert.deepEqual(serialize("xlsx", input), bytes);
  const empty = unzip(serialize("xlsx", { ...input, columns: [], rows: [] }));
  assert.match(empty["xl/worksheets/sheet1.xml"], /<sheetData><\/sheetData>/);
});

test("XLSX helpers escape XML, name columns and sanitize sheet names", () => {
  assert.equal(xmlText("a&b<c>\u0001_x0041_"), "a&amp;b&lt;c&gt;_x0001__x005F_x0041_");
  assert.equal(xmlText("😀 \ud800"), "😀 _xD800_");
  assert.deepEqual([0, 25, 26, 27, 701, 702, 16383].map(columnName), ["A", "Z", "AA", "AB", "ZZ", "AAA", "XFD"]);
  assert.equal(sheetName("a/b:c*d?e[f]g\\h"), "a b c d e f g h");
  assert.equal(sheetName("'''"), "Result");
  assert.equal(sheetName("x".repeat(40)).length, 31);
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("parseDelimited handles quotes, CRLF and strict errors", () => {
  assert.deepEqual(parseDelimited('a,"b,""c"""\r\n"x\ny",\n', ",", true), [
    ["a", 'b,"c"'],
    ["x\ny", ""],
  ]);
  assert.deepEqual(parseDelimited('5" screen,ok', ",", true), [['5" screen', "ok"]]);
  assert.throws(() => parseDelimited('"open', ",", true), /Unterminated/);
  assert.throws(() => parseDelimited('"a"b', ",", true), /closing quote/);
  assert.deepEqual(parseDelimited('"a"b', ",", false), [["ab"]]);
  assert.deepEqual(parseDelimited("", ",", true), []);
  assert.deepEqual(parseDelimited('""', ",", true), [[""]]);
});

test("parseClipboardTable understands spreadsheet, CSV and single-column pastes", () => {
  assert.deepEqual(parseClipboardTable("a\tb\r\n1\t\r\n"), [["a", "b"], ["1", ""]]);
  assert.deepEqual(parseClipboardTable('"multi\nline"\tx\ny\tz'), [["multi\nline", "x"], ["y", "z"]]);
  assert.deepEqual(parseClipboardTable("a,b\n1,2\n"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseClipboardTable("Hello, world"), [["Hello, world"]]);
  assert.deepEqual(parseClipboardTable("one\ntwo, three\n"), [["one"], ["two, three"]]);
  assert.deepEqual(parseClipboardTable('"cell\nwith break"\nnext'), [["cell\nwith break"], ["next"]]);
  assert.deepEqual(parseClipboardTable(""), []);
  assert.deepEqual(parseClipboardTable("\n"), [[""]]);
  assert.deepEqual(parseClipboardTable("x"), [["x"]]);
  // TSV copied from the grid pastes back unchanged.
  const copied = clipboardText("tsv", { ...input, rows: [["a\tb", 'q"', null], ["l1\nl2", "", "x"]] });
  assert.deepEqual(parseClipboardTable(copied), [["a\tb", 'q"', ""], ["l1\nl2", "", "x"]]);
});

test("cellText renders NULL, bytes, numbers and truncates safely", () => {
  assert.equal(cellText(null), "NULL");
  assert.equal(cellText(new Uint8Array([1, 171])), "0x01ab");
  assert.equal(cellText(new Uint8Array(1000), 8), "0x00000…");
  assert.equal(cellText(12n), "12");
  assert.equal(cellText(false), "false");
  assert.equal(cellText(1.5), "1.5");
  assert.equal(cellText("abcdef", 4), "abc…");
  assert.equal(cellText("abc", 3), "abc");
  assert.equal(cellText("ab😀cd", 4), "ab…");
  assert.equal(cellText("abc", 0), "abc");
  assert.equal(cellText("abc", 1), "…");
});
