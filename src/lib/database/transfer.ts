// Moving data in and out: SQL dumps, copying a table between connections and
// mapping imported files onto table columns.
//
// CONTRACT: shared by the dump/restore, copy-table and import-wizard tools.
import { tableInfoFromDetails, type TableInfo } from "./catalog.ts";
import { identifier, type Cell, type GridEdit } from "./gridEdits.ts";
import type { DatabaseEngine, MetadataContext, ObjectKind, ObjectRef, TableDetails } from "./types.ts";
import { describeTable, objectDdl, qualifiedName as qualified } from "./metadata.ts";
import { browseStatement, convertText, typeCategory } from "./browse.ts";
import { insertStatements, parseDelimited } from "./exporters.ts";
import { escapeRegExp, hex } from "./textCodec.ts";
import { decodeTypedCell } from "./typedImport.ts";

export interface DumpOptions {
  structure: boolean;
  data: boolean;
  /** Emit DROP ... IF EXISTS before each CREATE. */
  dropExisting: boolean;
  /** Rows per INSERT statement. */
  batchSize: number;
}

export interface TransferProgress {
  table: string;
  rows: number;
  done: boolean;
}

/** Rows read per page while dumping or copying. */
const PAGE_ROWS = 1000;
const MAX_IMPORT_ROWS = 1_000_000;

/** Metadata access used by dumps; injectable for tests. */
export interface DumpSource {
  describeTable(ctx: MetadataContext, ref: ObjectRef): Promise<TableDetails>;
  objectDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string>;
}

function refKey(ref: { schema: string; name: string }): string {
  return ref.schema + "\u0000" + ref.name;
}

/** Kahn's algorithm in input order; items left in a cycle follow at the end. */
function topological<T>(
  items: readonly T[],
  key: (item: T) => string,
  needs: (item: T) => string[],
): { ordered: T[]; cyclic: T[] } {
  const known = new Set(items.map(key));
  const pending = new Map(
    items.map((item) => [key(item), new Set(needs(item).filter((dep) => dep !== key(item) && known.has(dep)))]),
  );
  const ordered: T[] = [];
  for (let progress = true; progress; ) {
    progress = false;
    for (const item of items) {
      const needed = pending.get(key(item));
      if (!needed || [...needed].some((dep) => pending.has(dep))) continue;
      ordered.push(item);
      pending.delete(key(item));
      progress = true;
    }
  }
  const cyclic = items.filter((item) => pending.has(key(item)));
  return { ordered: [...ordered, ...cyclic], cyclic };
}

/**
 * Tables ordered so referenced tables come first. Self references are
 * ignored; tables in a cycle follow in input order and are reported.
 */
export function dependencyOrder(tables: readonly TableDetails[]): { ordered: TableDetails[]; cyclic: TableDetails[] } {
  return topological(
    tables,
    (t) => refKey(t.ref),
    (t) => t.foreignKeys.map((fk) => refKey({ schema: fk.refSchema || t.ref.schema, name: fk.refTable })),
  );
}

interface Definition {
  ref: ObjectRef;
  ddl: string;
}

/** Views ordered so a view named in another view's DDL comes first. */
function viewOrder(views: Definition[]): Definition[] {
  const word = "[\\p{L}\\p{N}_$]";
  const mentions = (ddl: string, name: string) =>
    new RegExp("(?<!" + word + ")" + escapeRegExp(name) + "(?!" + word + ")", "iu").test(ddl);
  return topological(
    views,
    (v) => refKey(v.ref),
    (v) => views.filter((other) => other !== v && mentions(v.ddl, other.ref.name)).map((other) => refKey(other.ref)),
  ).ordered;
}

const MODULE_KINDS = new Set<ObjectKind>(["view", "materialized-view", "function", "procedure", "trigger"]);

/** DDL text terminated for the engine's script runner (GO batches, DELIMITER blocks). */
function terminated(engine: DatabaseEngine, kind: ObjectKind, ddl: string): string {
  const body = ddl.trim().replace(/;\s*$/, "");
  if (engine === "sqlserver" && MODULE_KINDS.has(kind)) return "GO\n" + body + "\nGO\n";
  if ((engine === "mysql" || engine === "mariadb") && ["function", "procedure", "trigger"].includes(kind))
    return "DELIMITER ;;\n" + body + ";;\nDELIMITER ;\n";
  return body + ";\n";
}

const DROP_WORDS: Record<ObjectKind, string> = {
  table: "TABLE",
  view: "VIEW",
  "materialized-view": "MATERIALIZED VIEW",
  function: "FUNCTION",
  procedure: "PROCEDURE",
  trigger: "TRIGGER",
  sequence: "SEQUENCE",
};

function dropStatement(engine: DatabaseEngine, ref: ObjectRef, ddl: string): string {
  if (ref.kind === "trigger" && engine === "postgresql") {
    const on = /\bON\s+((?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*)(?:\.(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*))?)/iu.exec(ddl);
    return on
      ? "DROP TRIGGER IF EXISTS " + identifier(engine, ref.name) + " ON " + on[1] + ";\n"
      : "-- DROP TRIGGER " + ref.name + ": its table is unknown\n";
  }
  return "DROP " + DROP_WORDS[ref.kind] + " IF EXISTS " + qualified(engine, ref) + ";\n";
}

function preamble(engine: DatabaseEngine): { start: string[]; end: string[] } {
  if (engine === "mysql" || engine === "mariadb")
    return { start: ["SET NAMES utf8mb4;", "SET FOREIGN_KEY_CHECKS = 0;"], end: ["SET FOREIGN_KEY_CHECKS = 1;"] };
  if (engine === "sqlite")
    return { start: ["PRAGMA foreign_keys = OFF;", "BEGIN;"], end: ["COMMIT;", "PRAGMA foreign_keys = ON;"] };
  return { start: [], end: [] };
}

/**
 * Streams a SQL dump of the given tables/views in dependency order. Reads
 * data page by page through `ctx.run`; never holds a whole table in memory.
 */
export async function* dumpScript(
  ctx: MetadataContext,
  objects: ObjectRef[],
  options: DumpOptions,
  onProgress?: (progress: TransferProgress) => void,
): AsyncGenerator<string> {
  yield* dumpScriptWith({ describeTable, objectDdl }, ctx, objects, options, onProgress);
}

/** `dumpScript` with explicit metadata access. */
export async function* dumpScriptWith(
  source: DumpSource,
  ctx: MetadataContext,
  objects: ObjectRef[],
  options: DumpOptions,
  onProgress?: (progress: TransferProgress) => void,
): AsyncGenerator<string> {
  const engine = ctx.engine;
  const unique = [...new Map(objects.map((o) => [o.kind + "\u0000" + refKey(o), o])).values()];
  const of = (...kinds: ObjectKind[]) => unique.filter((o) => kinds.includes(o.kind));
  const details: TableDetails[] = [];
  for (const ref of of("table")) details.push(await source.describeTable(ctx, ref));
  const { ordered, cyclic } = dependencyOrder(details);
  // Sequential on purpose: one connection runs one request at a time.
  const definitions = async (...kinds: ObjectKind[]): Promise<Definition[]> => {
    const out: Definition[] = [];
    if (!options.structure) return out;
    for (const ref of of(...kinds)) {
      try {
        out.push({ ref, ddl: await source.objectDdl(ctx, ref) });
      } catch (e) {
        throw Error("Cannot read the definition of " + ref.schema + "." + ref.name + ": " + String(e));
      }
    }
    return out;
  };
  const tableDdl = await definitions("table");
  const ddlOf = new Map(tableDdl.map((d) => [refKey(d.ref), d.ddl]));
  const sequences = await definitions("sequence");
  const routines = await definitions("function", "procedure");
  const views = viewOrder(await definitions("view", "materialized-view"));
  const triggers = await definitions("trigger");
  const { start, end } = preamble(engine);
  const header = [
    "-- Voltius SQL dump",
    "-- Engine: " + engine + (ctx.database ? ", database: " + ctx.database : ""),
    "-- Created: " + new Date().toISOString(),
    ...(cyclic.length ? ["-- Circular foreign keys: " + cyclic.map((t) => t.ref.name).join(", ") + " (check the CREATE order)"] : []),
    "",
    ...start,
    "",
  ];
  yield header.join("\n");
  if (options.structure) {
    if (options.dropExisting) {
      const drops = [
        ...triggers.map((t) => dropStatement(engine, t.ref, t.ddl)),
        ...[...views].reverse().map((v) => dropStatement(engine, v.ref, v.ddl)),
        ...routines.map((r) => dropStatement(engine, r.ref, r.ddl)),
        ...[...ordered].reverse().map((t) => dropStatement(engine, t.ref, "")),
        ...sequences.map((s) => dropStatement(engine, s.ref, s.ddl)),
      ];
      if (drops.length) yield drops.join("") + "\n";
    }
    for (const s of sequences) yield terminated(engine, "sequence", s.ddl) + "\n";
    for (const t of ordered) yield terminated(engine, "table", ddlOf.get(refKey(t.ref)) ?? "") + "\n";
    for (const r of routines) yield terminated(engine, r.ref.kind, r.ddl) + "\n";
    for (const v of views) yield terminated(engine, v.ref.kind, v.ddl) + "\n";
  }
  if (options.data) for (const table of ordered) yield* tableData(ctx, table, options.batchSize, onProgress);
  for (const t of triggers) yield terminated(engine, "trigger", t.ddl) + "\n";
  if (end.length) yield end.join("\n") + "\n";
}

/** Reads one page; a truncated empty page means a single row exceeds the transfer budget. */
async function readPage(ctx: MetadataContext, table: TableInfo, offset: number): Promise<{ rows: Cell[][]; more: boolean }> {
  const statement = browseStatement(ctx.engine, table, { offset, limit: PAGE_ROWS, sort: [], filters: [], conjunction: "and" });
  const [result] = await ctx.run(statement, { maxRows: PAGE_ROWS });
  const rows = result?.rows ?? [];
  if (!rows.length && result?.truncated) throw Error("A row of " + table.name + " is too large to transfer");
  return { rows, more: rows.length > 0 && (rows.length >= PAGE_ROWS || !!result?.truncated) };
}

async function* tableData(
  ctx: MetadataContext,
  table: TableDetails,
  batchSize: number,
  onProgress?: (progress: TransferProgress) => void,
): AsyncGenerator<string> {
  const engine = ctx.engine;
  const info = tableInfoFromDetails(table, true);
  // Identity/serial values are kept so foreign keys still match; computed columns are skipped.
  const fields = table.columns.map((c, i) => ({ c, i })).filter(({ c }) => c.writable || c.autoIncrement);
  if (!fields.length) return;
  const target = qualified(engine, table.ref);
  const names = fields.map(({ c }) => c.name);
  const identity = fields.some(({ c }) => c.autoIncrement && !c.writable);
  const overriding = engine === "postgresql" && identity ? "OVERRIDING SYSTEM VALUE" : "";
  const identityInsert = engine === "sqlserver" && fields.some(({ c }) => c.autoIncrement);
  if (identityInsert) yield "SET IDENTITY_INSERT " + target + " ON;\n";
  let rows = 0;
  for (let more = true; more; ) {
    const page = await readPage(ctx, info, rows);
    more = page.more;
    if (!page.rows.length) break;
    const values = page.rows.map((row) => fields.map(({ i }) => row[i] ?? null));
    yield insertStatements(engine, target, names, values, batchSize, overriding).join("\n") + "\n";
    rows += page.rows.length;
    onProgress?.({ table: table.ref.name, rows, done: false });
  }
  if (identityInsert) yield "SET IDENTITY_INSERT " + target + " OFF;\n";
  if (engine === "postgresql" && rows > 0) {
    const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'";
    for (const { c } of fields.filter(({ c }) => c.autoIncrement)) {
      const column = identifier(engine, c.name);
      yield `SELECT setval(pg_get_serial_sequence(${literal(target)}, ${literal(c.name)}), MAX(${column})) FROM ${target} HAVING MAX(${column}) IS NOT NULL;\n`;
    }
  }
  yield "\n";
  onProgress?.({ table: table.ref.name, rows, done: true });
}

export interface ColumnMapping {
  /** Index in the source header / source table projection. */
  source: number;
  /** Index in the target TableInfo columns. */
  target: number;
}

function checkMapping(mapping: ColumnMapping[], sourceWidth: number, table: TableInfo): void {
  if (!mapping.length) throw Error("Map at least one column");
  const targets = new Set<number>();
  for (const { source, target } of mapping) {
    const column = table.columns[target];
    if (!Number.isInteger(source) || source < 0 || source >= sourceWidth) throw Error("Unknown source column");
    if (!column) throw Error("Unknown target column");
    if (!column.writable) throw Error("Column " + column.name + " is read-only");
    if (targets.has(target)) throw Error("Column " + column.name + " is mapped twice");
    targets.add(target);
  }
}

/** Booleans become "1"/"0" for boolean and integer targets (BIT, TINYINT(1), SQLite). */
function adaptCell(value: Cell, type: string): Cell {
  if (typeof value !== "boolean") return value;
  const category = typeCategory(type);
  return category === "boolean" || category === "integer" ? (value ? "1" : "0") : value;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason instanceof Error ? signal.reason : new DOMException("The copy was cancelled", "AbortError");
}

/**
 * Copies rows from `source` to `target` page by page. `applyRows` writes one
 * batch of inserts on the target connection and must be transactional.
 */
export async function copyTableRows(
  source: MetadataContext,
  sourceTable: TableInfo,
  targetTable: TableInfo,
  mapping: ColumnMapping[],
  applyRows: (edits: GridEdit[]) => Promise<void>,
  onProgress?: (progress: TransferProgress) => void,
  signal?: AbortSignal,
): Promise<number> {
  checkMapping(mapping, sourceTable.columns.length, targetTable);
  let copied = 0;
  for (let more = true; more; ) {
    if (signal?.aborted) throw abortError(signal);
    const page = await readPage(source, sourceTable, copied);
    more = page.more;
    if (!page.rows.length) break;
    if (signal?.aborted) throw abortError(signal);
    const edits: GridEdit[] = page.rows.map((row) => ({
      kind: "insert",
      values: new Map(mapping.map(({ source: s, target: t }) => [t, adaptCell(row[s] ?? null, targetTable.columns[t].type)])),
    }));
    await applyRows(edits);
    copied += page.rows.length;
    onProgress?.({ table: targetTable.name, rows: copied, done: false });
  }
  onProgress?.({ table: targetTable.name, rows: copied, done: true });
  return copied;
}

/** Proposes a header-to-column mapping by normalized name. */
export function guessMapping(
  header: string[],
  table: TableInfo,
): ColumnMapping[] {
  const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const passes: ((name: string) => string)[] = [(n) => n, (n) => n.toLowerCase(), normalize];
  const mapped = new Map<number, number>();
  const used = new Set<number>();
  for (const key of passes) {
    header.forEach((name, source) => {
      if (mapped.has(source) || !key(name)) return;
      const target = table.columns.findIndex((c, i) => c.writable && !used.has(i) && key(c.name) === key(name));
      if (target < 0) return;
      mapped.set(source, target);
      used.add(target);
    });
  }
  return [...mapped].sort((a, b) => a[0] - b[0]).map(([source, target]) => ({ source, target }));
}

export interface ParsedImport {
  header: string[];
  rows: string[][];
  /**
   * NDJSON only: exact values aligned with `rows` (NULL, 64-bit integers,
   * bytes). `rows` then shows NULL as \N and bytes as hex.
   */
  cells?: Cell[][];
}

function detectSeparator(text: string): string {
  const line = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  const candidates = ["\t", ",", ";", "|"];
  const counts = candidates.map((c) => line.split(c).length - 1);
  const best = Math.max(...counts);
  return best ? candidates[counts.indexOf(best)] : ",";
}

function importText(cell: Cell): string {
  if (cell === null) return "\\N";
  if (cell instanceof Uint8Array) return hex(cell);
  return String(cell);
}

function jsonCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === "number")
    return Number.isSafeInteger(value) ? BigInt(value) : value;
  if (typeof value === "string" || typeof value === "boolean") return value;
  return JSON.stringify(value);
}

function parseLine(line: string, n: number): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw Error("Line " + n + " is not valid JSON");
  }
}

function parseJsonLines(text: string): ParsedImport {
  const lines = text.split(/\r?\n/).map((line, i) => ({ line, n: i + 1 })).filter((l) => l.line.trim());
  if (!lines.length) throw Error("The file is empty");
  if (lines.length > MAX_IMPORT_ROWS + 1) throw Error("The file has more than 1,000,000 rows");
  const first = parseLine(lines[0].line, lines[0].n);
  let header: string[];
  let cells: Cell[][];
  if (first && typeof first === "object" && Array.isArray((first as { columns?: unknown }).columns)) {
    header = (first as { columns: unknown[] }).columns.map(String);
    cells = lines.slice(1).map(({ line, n }) => {
      const data = parseLine(line, n);
      if (!Array.isArray(data) || data.length !== header.length) throw Error("Line " + n + " has an unexpected field count");
      try {
        return data.map(decodeTypedCell);
      } catch (e) {
        throw Error("Line " + n + ": " + (e instanceof Error ? e.message : String(e)));
      }
    });
  } else {
    const objects = lines.map(({ line, n }, i) => {
      const data = i === 0 ? first : parseLine(line, n);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Line " + n + " is not a JSON object");
      return data as Record<string, unknown>;
    });
    header = [...new Set(objects.flatMap((o) => Object.keys(o)))];
    cells = objects.map((o) => header.map((key) => jsonCell(o[key])));
  }
  return { header, rows: cells.map((row) => row.map(importText)), cells };
}

/** Parses CSV/TSV (auto-detected delimiter) or NDJSON exports for the wizard. */
export function parseImportFile(name: string, text: string): ParsedImport {
  const body = text.replace(/^﻿/, "");
  const lower = name.toLowerCase();
  const firstLine = body.trimStart().split(/\r?\n/, 1)[0] ?? "";
  if (/\.(ndjson|jsonl)$/.test(lower) || (!/\.(csv|tsv|tab|txt)$/.test(lower) && firstLine.startsWith("{")))
    return parseJsonLines(body);
  const separator = /\.(tsv|tab)$/.test(lower) ? "\t" : detectSeparator(body);
  const records = parseDelimited(body, separator, true).filter((r) => r.length > 1 || r[0] !== "");
  if (!records.length) throw Error("The file is empty");
  if (records.length > MAX_IMPORT_ROWS + 1) throw Error("The file has more than 1,000,000 rows");
  const width = records.reduce((max, r) => Math.max(max, r.length), 0);
  const header = Array.from({ length: width }, (_, i) => records[0][i]?.trim() || "column" + (i + 1));
  const rows = records.slice(1).map((r) => (r.length < width ? [...r, ...Array<string>(width - r.length).fill("")] : r));
  return { header, rows };
}

/**
 * Converts parsed rows into insert edits using the mapping. `nullToken`
 * marks text that becomes NULL (e.g. "\\N" or empty string).
 */
export function importEdits(
  data: ParsedImport,
  table: TableInfo,
  mapping: ColumnMapping[],
  nullToken: string | null,
): GridEdit[] {
  checkMapping(mapping, data.header.length, table);
  return data.rows.map((row, r) => {
    const values = new Map<number, Cell>();
    for (const { source, target } of mapping) {
      const column = table.columns[target];
      const typed = data.cells?.[r]?.[source];
      try {
        if (data.cells) values.set(target, typeof typed === "string" ? coerceCell(typed, column.type) : adaptCell(typed ?? null, column.type));
        else {
          const text = row[source] ?? "";
          values.set(target, nullToken !== null && text === nullToken ? null : coerceCell(text, column.type));
        }
      } catch (e) {
        throw Error(`Row ${r + 1}, column ${column.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { kind: "insert", values };
  });
}

/**
 * Converts one text value to the cell type the column expects: integers →
 * bigint, floats → number, decimals stay exact text, booleans → "1"/"0"
 * (accepted by PostgreSQL, MySQL, SQL Server and SQLite alike), binary from
 * hex. Throws a readable error for text that does not fit the type.
 */
export function coerceCell(text: string, nativeType: string): Cell {
  return convertText(typeCategory(nativeType), text, true);
}
