// Minimal Office Open XML workbook writer: one sheet, inline strings, numbers
// as numbers, bold header, frozen first row. Packed as a ZIP with stored
// (uncompressed) entries so no compression library is needed.
import type { Cell } from "./gridEdits.ts";
import { hex } from "./textCodec.ts";

/** Excel's limits. */
const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;
const MAX_CELL_TEXT = 32_767;
const MAX_WIDTH = 60;
const WIDTH_SAMPLE = 200;
/** Cell styles defined in styles.xml. */
const STYLE_HEADER = 1;
const STYLE_QUOTED = 2;
const STYLE_HEADER_QUOTED = 3;
/** Text a spreadsheet would run as a formula (same rule as the backend CSV export). */
export const FORMULA = /^[\t\r\n]|^\s*[=+@-]/;

// ---------------------------------------------------------------------------
// ZIP

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 1980-01-01 00:00, the DOS epoch: keeps archives byte-for-byte reproducible. */
const DOS_DATE = (1 << 5) | 1;
const UTF8_FLAG = 0x0800;

/** ZIP archive with stored entries. */
export function zipStored(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const size = file.data.length;
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, UTF8_FLAG, true);
    l.setUint16(8, 0, true);
    l.setUint16(10, 0, true);
    l.setUint16(12, DOS_DATE, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, size, true);
    l.setUint32(22, size, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, UTF8_FLAG, true);
    c.setUint16(14, DOS_DATE, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, file.data);
    centrals.push(central);
    offset += local.length + size;
    if (offset > 0xffffffff) throw Error("The workbook is too large for a ZIP archive");
  }
  const directorySize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, directorySize, true);
  e.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Workbook

/** XML text with ST_Xstring escapes for characters XML 1.0 cannot carry. */
export function xmlText(text: string): string {
  return text
    .replace(/_x[0-9A-Fa-f]{4}_/g, (m) => "_x005F" + m)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
      (c) => "_x" + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0") + "_",
    );
}

/** A1-style column letters for a 0-based index. */
export function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function stringCell(ref: string, text: string, header: boolean): string {
  const value = text.length > MAX_CELL_TEXT ? Array.from(text).slice(0, MAX_CELL_TEXT).join("") : text;
  const quoted = FORMULA.test(value);
  const style = header ? (quoted ? STYLE_HEADER_QUOTED : STYLE_HEADER) : quoted ? STYLE_QUOTED : 0;
  const space = /^\s|\s$|\n/.test(value) ? ' xml:space="preserve"' : "";
  return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t${space}>${xmlText(value)}</t></is></c>`;
}

function cellXml(ref: string, value: Cell): string {
  if (value === null) return "";
  if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  if (typeof value === "number")
    return Number.isFinite(value) ? `<c r="${ref}"><v>${Object.is(value, -0) ? 0 : value}</v></c>` : stringCell(ref, String(value), false);
  if (typeof value === "bigint") {
    const safe = value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER);
    return safe ? `<c r="${ref}"><v>${value.toString()}</v></c>` : stringCell(ref, value.toString(), false);
  }
  if (value instanceof Uint8Array) return stringCell(ref, hex(value), false);
  return stringCell(ref, value, false);
}

function displayWidth(value: Cell): number {
  if (value === null) return 0;
  const text = value instanceof Uint8Array ? hex(value) : String(value);
  return Math.max(...text.split("\n").map((line) => Array.from(line).length));
}

function sheetXml(columns: string[], rows: Cell[][]): string {
  const width = rows.reduce((max, row) => Math.max(max, row.length), columns.length);
  const lines = [
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`,
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`,
  ];
  const last = rows.length + (columns.length ? 1 : 0);
  if (width && last) lines.push(`<dimension ref="A1:${columnName(width - 1)}${last}"/>`);
  if (columns.length)
    lines.push(`<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`);
  lines.push(`<sheetFormatPr defaultRowHeight="15"/>`);
  if (width) {
    const sample = rows.slice(0, WIDTH_SAMPLE);
    const cols = Array.from({ length: width }, (_, i) => {
      const chars = sample.reduce((max, row) => Math.max(max, displayWidth(row[i] ?? null)), displayWidth(columns[i] ?? null));
      const w = Math.min(MAX_WIDTH, Math.max(8, chars + 2));
      return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
    });
    lines.push(`<cols>${cols.join("")}</cols>`);
  }
  lines.push("<sheetData>");
  if (columns.length)
    lines.push(`<row r="1">${columns.map((name, i) => stringCell(columnName(i) + "1", name, true)).join("")}</row>`);
  rows.forEach((row, r) => {
    const n = r + 1 + (columns.length ? 1 : 0);
    lines.push(`<row r="${n}">${row.map((value, i) => cellXml(columnName(i) + n, value)).join("")}</row>`);
  });
  lines.push("</sheetData></worksheet>");
  return lines.join("");
}

/** Excel sheet names: 1–31 characters, none of []:*?/\ and no outer apostrophes. */
export function sheetName(name: string): string {
  const clean = Array.from(name.replace(/[[\]:*?/\\\u0000-\u001f]/g, " ").trim().replace(/^'+|'+$/g, ""))
    .slice(0, 31)
    .join("")
    .trim();
  return clean || "Result";
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" quotePrefix="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/**
 * XLSX bytes for one result. Text that Excel would read as a formula gets the
 * quote-prefix style, so it stays text even when edited (the value is unchanged).
 */
export function xlsxWorkbook(columns: string[], rows: Cell[][], name: string): Uint8Array {
  const width = rows.reduce((max, row) => Math.max(max, row.length), columns.length);
  if (width > MAX_COLUMNS) throw Error("Excel supports at most 16,384 columns");
  if (rows.length + (columns.length ? 1 : 0) > MAX_ROWS) throw Error("Excel supports at most 1,048,576 rows");
  const encoder = new TextEncoder();
  const file = (path: string, text: string) => ({ name: path, data: encoder.encode(text) });
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
  const rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const sheet = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  return zipStored([
    file(
      "[Content_Types].xml",
      header +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="${sheet}.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${sheet}.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="${sheet}.styles+xml"/></Types>`,
    ),
    file("_rels/.rels", header + `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rels}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    file(
      "xl/workbook.xml",
      header +
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rels}">` +
        `<sheets><sheet name="${xmlText(sheetName(name))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    file(
      "xl/_rels/workbook.xml.rels",
      header +
        `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rels}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${rels}/styles" Target="styles.xml"/></Relationships>`,
    ),
    file("xl/styles.xml", STYLES),
    file("xl/worksheets/sheet1.xml", sheetXml(columns, rows)),
  ]);
}
