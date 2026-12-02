// Catalog-aware completion for the SQL editor (pure). Resolves table aliases
// in the current statement so `FROM orders o` + `o.` offers the columns of
// orders. Keywords come from the CodeMirror dialect; this adds schemas,
// tables, columns, aliases and functions.
import { identifier } from "@/lib/database/gridEdits";
import { unquote } from "@/lib/database/sql/lexer";
import type { DatabaseEngine } from "@/lib/database/types";
import { isIdentifier, isWord, readQualifiedName, tokenize, type Token } from "./sqlTokens";

export interface CatalogTable {
  schema: string;
  name: string;
  columns: string[];
}

export interface Catalog {
  schemas: string[];
  tables: CatalogTable[];
  defaultSchema: string | null;
}

export interface TableRef {
  schema: string | null;
  name: string;
  alias: string | null;
}

export type CompletionKind = "column" | "table" | "schema" | "alias" | "function";

export interface SqlCompletion {
  label: string;
  kind: CompletionKind;
  detail?: string;
  /** Text to insert when it differs from the label (quoting, qualification). */
  apply?: string;
  boost?: number;
}

export interface CompletionResult {
  /** Offset (inside the statement) where the completed word starts. */
  from: number;
  options: SqlCompletion[];
}

/** Builds the completion catalog from `useAllColumns` data ("schema.table" → columns). */
export function buildCatalog(
  columns: Record<string, string[]>,
  schemas: string[] = [],
  defaultSchema: string | null = null,
): Catalog {
  const tables = Object.entries(columns).map(([key, cols]) => {
    const dot = key.indexOf(".");
    return dot < 0
      ? { schema: "", name: key, columns: cols }
      : { schema: key.slice(0, dot), name: key.slice(dot + 1), columns: cols };
  });
  const allSchemas = new Set([...schemas, ...tables.map((t) => t.schema).filter(Boolean)]);
  return { schemas: [...allSchemas].sort(), tables, defaultSchema };
}

const SOURCE_KEYWORDS = ["FROM", "JOIN", "UPDATE", "INTO", "TABLE"];
const NOT_ALIAS = new Set(
  (
    "WHERE JOIN ON LEFT RIGHT INNER OUTER CROSS FULL NATURAL GROUP ORDER LIMIT OFFSET FETCH SET " +
    "VALUES USING UNION INTERSECT EXCEPT HAVING WINDOW FOR RETURNING LATERAL WITH SELECT AS " +
    "TABLESAMPLE STRAIGHT_JOIN OUTPUT DEFAULT"
  ).split(" "),
);

function readTableRef(engine: DatabaseEngine, tokens: Token[], start: number) {
  const name = readQualifiedName(engine, tokens, start);
  if (!name) return null;
  const parts = name.parts.slice(-2);
  let i = name.next;
  if (isWord(tokens[i], "AS")) i += 1;
  const candidate = tokens[i];
  const alias =
    isIdentifier(candidate) && !(candidate.kind === "word" && NOT_ALIAS.has(candidate.text.toUpperCase()))
      ? candidate.value
      : null;
  const ref: TableRef = {
    schema: parts.length === 2 ? parts[0] : null,
    name: parts[parts.length - 1],
    alias,
  };
  return { ref, next: alias ? i + 1 : name.next };
}

/** Tables referenced by FROM / JOIN / UPDATE / INTO in a statement, with their aliases. */
export function tableRefs(engine: DatabaseEngine, sql: string): TableRef[] {
  const tokens = tokenize(sql, engine);
  const refs: TableRef[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isWord(tokens[i], ...SOURCE_KEYWORDS)) continue;
    const listed = isWord(tokens[i], "FROM");
    let at = i + 1;
    for (;;) {
      const read = readTableRef(engine, tokens, at);
      if (!read) break;
      refs.push(read.ref);
      at = read.next;
      if (!listed || tokens[at]?.text !== ",") break;
      at += 1;
    }
  }
  return refs;
}

const QUALIFIED_TAIL = /((?:(?:[\w$]+|"[^"]*"|`[^`]*`|\[[^\]]*\])\.)+)([\w$]*)$/;

/** The qualifier chain (`o.` / `public.orders.`) and word prefix before the cursor. */
export function completionTarget(textBefore: string): { qualifier: string[]; prefix: string } {
  const qualified = QUALIFIED_TAIL.exec(textBefore);
  if (qualified) {
    const chain = qualified[1].slice(0, -1);
    const parts = chain.match(/[\w$]+|"[^"]*"|`[^`]*`|\[[^\]]*\]/g) ?? [];
    return { qualifier: parts.map((text) => unquote({ text })), prefix: qualified[2] };
  }
  return { qualifier: [], prefix: /[\w$]*$/.exec(textBefore)?.[0] ?? "" };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function findTables(catalog: Catalog, name: string, schema: string | null): CatalogTable[] {
  const matches = catalog.tables.filter(
    (t) => same(t.name, name) && (schema === null || same(t.schema, schema)),
  );
  if (schema !== null || matches.length < 2) return matches;
  const preferred = matches.filter((t) => catalog.defaultSchema && same(t.schema, catalog.defaultSchema));
  return preferred.length ? preferred : matches;
}

function needsQuote(engine: DatabaseEngine, name: string): boolean {
  return engine === "postgresql"
    ? !/^[a-z_][a-z0-9_$]*$/.test(name)
    : !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name);
}

function quoted(engine: DatabaseEngine, name: string): string | undefined {
  return needsQuote(engine, name) ? identifier(engine, name) : undefined;
}

function columnOptions(engine: DatabaseEngine, table: CatalogTable, boost: number): SqlCompletion[] {
  return table.columns.map<SqlCompletion>((column) => ({
    label: column,
    kind: "column",
    detail: table.name,
    apply: quoted(engine, column),
    boost,
  }));
}

function tableOptions(engine: DatabaseEngine, tables: CatalogTable[], qualify: (t: CatalogTable) => boolean) {
  return tables.map<SqlCompletion>((table) => {
    const name = quoted(engine, table.name) ?? table.name;
    const schema = quoted(engine, table.schema) ?? table.schema;
    return {
      label: table.name,
      kind: "table",
      detail: table.schema || undefined,
      apply: qualify(table) && table.schema ? schema + "." + name : name === table.name ? undefined : name,
    };
  });
}

function resolveQualifier(qualifier: string[], refs: TableRef[], catalog: Catalog) {
  if (qualifier.length >= 2) {
    const [schema, name] = qualifier.slice(-2);
    return { tables: findTables(catalog, name, schema), schemaTables: [] as CatalogTable[] };
  }
  const [q] = qualifier;
  const ref =
    refs.find((r) => r.alias !== null && same(r.alias, q)) ??
    refs.find((r) => r.alias === null && same(r.name, q));
  const tables = ref ? findTables(catalog, ref.name, ref.schema) : findTables(catalog, q, null);
  const schemaTables = catalog.tables.filter((t) => same(t.schema, q));
  return { tables: tables.slice(0, 1), schemaTables };
}

function previousKeyword(engine: DatabaseEngine, textBefore: string): string {
  const tokens = tokenize(textBefore, engine).filter((t) => t.kind === "word");
  const last = tokens[tokens.length - 1];
  const beforeLast = tokens[tokens.length - 2];
  const endsInWord = /[\w$]$/.test(textBefore);
  return ((endsInWord ? beforeLast : last)?.text ?? "").toUpperCase();
}

function unqualifiedOptions(
  engine: DatabaseEngine,
  textBefore: string,
  refs: TableRef[],
  catalog: Catalog,
  functions: string[],
): SqlCompletion[] {
  const keyword = previousKeyword(engine, textBefore);
  const wantsTable = SOURCE_KEYWORDS.includes(keyword);
  const referenced = refs.flatMap((r) => findTables(catalog, r.name, r.schema).slice(0, 1));
  const columns = wantsTable ? [] : referenced.flatMap((t) => columnOptions(engine, t, 2));
  const aliases = refs
    .filter((r) => r.alias !== null)
    .map<SqlCompletion>((r) => ({ label: r.alias as string, kind: "alias", detail: r.name, boost: 1 }));
  const tables = tableOptions(engine, catalog.tables, (t) => !!catalog.defaultSchema && !same(t.schema, catalog.defaultSchema))
    .map((o) => ({ ...o, boost: wantsTable ? 3 : -1 }));
  const schemas = catalog.schemas.map<SqlCompletion>((s) => ({
    label: s,
    kind: "schema",
    apply: quoted(engine, s),
    boost: wantsTable ? 1 : -2,
  }));
  const fns = wantsTable
    ? []
    : functions.map<SqlCompletion>((f) => ({ label: f, kind: "function", boost: -1 }));
  return [...columns, ...aliases, ...tables, ...schemas, ...fns];
}

/**
 * Completion options at `offset` inside `statement`. Returns null when there
 * is nothing to complete (no prefix and not explicitly requested).
 */
export function completeSql(input: {
  engine: DatabaseEngine;
  statement: string;
  offset: number;
  catalog: Catalog;
  functions?: string[];
  explicit?: boolean;
}): CompletionResult | null {
  const { engine, statement, offset, catalog } = input;
  const textBefore = statement.slice(0, offset);
  const { qualifier, prefix } = completionTarget(textBefore);
  const from = offset - prefix.length;
  const refs = tableRefs(engine, statement);
  if (qualifier.length) {
    const { tables, schemaTables } = resolveQualifier(qualifier, refs, catalog);
    const options = [
      ...tables.flatMap((t) => columnOptions(engine, t, 2)),
      ...tableOptions(engine, schemaTables, () => false),
    ];
    return options.length ? { from, options } : null;
  }
  if (!prefix && !input.explicit) return null;
  return { from, options: unqualifiedOptions(engine, textBefore, refs, catalog, input.functions ?? []) };
}
