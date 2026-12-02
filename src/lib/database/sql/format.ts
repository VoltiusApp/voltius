// Token-based SQL pretty printer. Keywords upper-case, one clause per line,
// subqueries and BEGIN ... END bodies indented, strings, quoted identifiers
// and comments untouched. Layout depends only on the tokens (plus whether
// adjacent tokens were glued and whether a comment had its own line), so
// formatting formatted text returns it unchanged.
import type { DatabaseEngine } from "../gridEdits.ts";
import { keyword, type Token } from "./lexer.ts";
import { splitSql, type Segment, type Split } from "./split.ts";

interface Note {
  text: string;
  line: boolean;
}
interface Leaf {
  type: "leaf";
  tok: Token;
  index: number;
  out: string;
  lead: Note[];
  trail: Note[];
  /** Whitespace or a comment separated this token from the previous one. */
  gap: boolean;
}
interface Group {
  type: "paren" | "block";
  open: Leaf[];
  children: Node[];
  close: Leaf[];
}
type Node = Leaf | Group;

const WIDTH = 80;
const KEYWORDS = new Set(
  (
    "SELECT FROM WHERE AND OR NOT IN IS NULL LIKE ILIKE BETWEEN EXISTS AS ON JOIN INNER LEFT RIGHT " +
    "FULL OUTER CROSS NATURAL USING GROUP BY ORDER HAVING LIMIT OFFSET FETCH ROWS ROW ONLY UNION ALL " +
    "DISTINCT INTERSECT EXCEPT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE VIEW INDEX UNIQUE " +
    "PRIMARY FOREIGN KEY REFERENCES CONSTRAINT DEFAULT CHECK DROP ALTER ADD COLUMN IF CASE WHEN THEN " +
    "ELSE END WITH RECURSIVE ASC DESC NULLS TRUE FALSE RETURNING CONFLICT DO NOTHING TOP OVER " +
    "PARTITION FILTER LATERAL ANY SOME TRUNCATE BEGIN COMMIT ROLLBACK TRANSACTION GRANT REVOKE TO " +
    "PROCEDURE FUNCTION RETURNS TRIGGER FOR EACH BEFORE AFTER INSTEAD OF REPLACE EXPLAIN ANALYZE " +
    "SHOW DECLARE EXEC EXECUTE CALL MERGE MATCHED COLLATE ESCAPE SIMILAR CURRENT_DATE " +
    "CURRENT_TIMESTAMP CURRENT_TIME CURRENT_USER SESSION_USER LOCALTIME LOCALTIMESTAMP SCHEMA " +
    "DATABASE SEQUENCE CASCADE RESTRICT TEMPORARY WINDOW USE PRAGMA VACUUM INTERVAL DUPLICATE " +
    "IGNORE AUTO_INCREMENT IDENTITY APPLY PIVOT UNPIVOT WITHIN ROLLUP CUBE MATERIALIZED " +
    "CONCURRENTLY RETURN WHILE LOOP DECLARE"
  ).split(" "),
);
const FUNCTIONS = new Set(
  (
    "COUNT SUM AVG MIN MAX COALESCE NULLIF CAST EXTRACT CONVERT ROW_NUMBER RANK DENSE_RANK NTILE " +
    "LAG LEAD FIRST_VALUE LAST_VALUE STRING_AGG ARRAY_AGG GROUP_CONCAT LISTAGG UPPER LOWER " +
    "SUBSTRING TRIM ROUND ABS NOW GREATEST LEAST LENGTH CONCAT ISNULL IFNULL NVL DATEADD DATEDIFF " +
    "DATE_TRUNC TO_CHAR JSON_AGG JSONB_AGG"
  ).split(" "),
);
/** Keywords that end a value, so a following - or + is binary. */
const VALUE_KEYWORDS = new Set(["NULL", "TRUE", "FALSE", "END", "CURRENT_DATE", "CURRENT_TIMESTAMP", "CURRENT_TIME", "LOCALTIME", "LOCALTIMESTAMP", "CURRENT_USER", "SESSION_USER"]);
/** Keywords that never name a function, so `KEYWORD (` is safe (MySQL rejects `COUNT (`). */
const SPACE_BEFORE_PAREN = new Set(
  (
    "IN VALUES AS ON USING AND OR NOT EXISTS OVER FILTER WITHIN FROM JOIN WHERE SELECT TABLE KEY " +
    "REFERENCES UNIQUE CHECK WITH RETURNS THEN ELSE WHEN RETURN DO ANY SOME ALL LATERAL SET IS " +
    "LIKE BETWEEN INDEX CONSTRAINT DEFAULT TOP INTO BY HAVING UNION EXCEPT INTERSECT"
  ).split(" "),
);
const SUBQUERY_STARTS = new Set(["SELECT", "WITH", "VALUES", "INSERT", "UPDATE", "DELETE", "MERGE"]);
const JOIN_WORDS = new Set(["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "STRAIGHT_JOIN", "OUTER"]);
const LIST_CLAUSES = new Set(["SELECT", "GROUP BY", "ORDER BY", "RETURNING", "SET", "VALUES", "WINDOW"]);

// ---------------------------------------------------------------------------
// Leaves and tree

function isPunct(node: Node | undefined, text: string): boolean {
  return !!node && node.type === "leaf" && node.tok.kind === "punct" && node.tok.text === text;
}

function word(node: Node | undefined): string {
  return node && node.type === "leaf" ? keyword(node.tok) : "";
}

function displayText(tokens: readonly Token[], codes: number[], i: number): string {
  const token = tokens[codes[i]];
  if (token.kind !== "word") return token.text;
  const prev = tokens[codes[i - 1]];
  const next = tokens[codes[i + 1]];
  if ((prev && prev.text === ".") || (next && next.text === ".")) return token.text;
  const upper = token.text.toUpperCase();
  const before = keyword(prev);
  if (KEYWORDS.has(upper)) return upper;
  if (FUNCTIONS.has(upper) && next && next.text === "(") return upper;
  if ((upper === "FIRST" || upper === "LAST") && (before === "NULLS" || before === "FETCH")) return upper;
  if (upper === "NEXT" && before === "FETCH") return upper;
  return token.text;
}

function leavesOf(tokens: readonly Token[], first: number, last: number): { leaves: Leaf[]; tail: Note[] } {
  const codes: number[] = [];
  for (let k = first; k <= last; k++) if (tokens[k].kind !== "space" && tokens[k].kind !== "comment") codes.push(k);
  const leaves: Leaf[] = [];
  let lead: Note[] = [];
  let newline = true;
  let gap = false;
  for (let k = first; k <= last; k++) {
    const token = tokens[k];
    if (token.kind === "space") {
      gap = true;
      if (token.text.includes("\n")) newline = true;
      continue;
    }
    const previous = leaves[leaves.length - 1];
    if (token.kind === "comment") {
      const note = { text: token.text, line: !!token.line };
      if (newline || !previous) lead.push(note);
      else previous.trail.push(note);
      gap = true;
      newline = false;
      continue;
    }
    const out = displayText(tokens, codes, leaves.length);
    leaves.push({ type: "leaf", tok: token, index: k, out, lead, trail: [], gap });
    lead = [];
    gap = false;
    newline = false;
  }
  return { leaves, tail: lead };
}

function buildTree(leaves: Leaf[], blocks: ReadonlyMap<number, number>): Node[] {
  let p = 0;
  const parse = (inParen: boolean, blockEnd: number): Node[] => {
    const nodes: Node[] = [];
    while (p < leaves.length) {
      const leaf = leaves[p];
      if (leaf.index === blockEnd || (inParen && isPunct(leaf, ")"))) return nodes;
      p++;
      if (isPunct(leaf, "(")) {
        const children = parse(true, blockEnd);
        const close = isPunct(leaves[p], ")") ? [leaves[p++]] : [];
        nodes.push({ type: "paren", open: [leaf], children, close });
      } else if (blocks.has(leaf.index)) {
        const end = blocks.get(leaf.index) ?? -1;
        const open = [leaf];
        if (["TRY", "CATCH"].includes(word(leaves[p]))) open.push(leaves[p++]);
        const children = parse(false, end);
        const close: Leaf[] = [];
        if (leaves[p] && leaves[p].index === end) {
          close.push(leaves[p++]);
          if (["TRY", "CATCH"].includes(word(leaves[p]))) close.push(leaves[p++]);
        }
        nodes.push({ type: "block", open, children, close });
      } else nodes.push(leaf);
    }
    return nodes;
  };
  return parse(false, -1);
}

// ---------------------------------------------------------------------------
// Writer

interface Writer {
  lines: string[];
  line: string;
  indent: number;
  cont: number;
  prev: Leaf | null;
  unary: boolean;
  breakNext: boolean;
}

function writer(): Writer {
  return { lines: [], line: "", indent: 0, cont: 1, prev: null, unary: false, breakNext: false };
}

function newline(w: Writer, indent: number): void {
  if (w.line.trim()) w.lines.push(w.line.trimEnd());
  w.line = "";
  w.indent = indent;
  w.breakNext = false;
}

function put(w: Writer, text: string, space: boolean): void {
  if (w.breakNext) newline(w, w.cont);
  if (!w.line) w.line = "  ".repeat(w.indent) + text;
  else w.line += (space ? " " : "") + text;
}

function written(w: Writer): string {
  return [...w.lines, w.line.trimEnd()].filter((l) => l.trim()).join("\n");
}

function isUnary(prev: Leaf | null, leaf: Leaf): boolean {
  if (leaf.tok.kind !== "op" || !["-", "+", "~"].includes(leaf.tok.text)) return false;
  if (!prev) return true;
  const kind = prev.tok.kind;
  if (kind === "op") return true;
  if (kind === "punct") return ["(", ",", "["].includes(prev.tok.text);
  const upper = keyword(prev.tok);
  return kind === "word" && KEYWORDS.has(upper) && !VALUE_KEYWORDS.has(upper);
}

function needSpace(w: Writer, leaf: Leaf): boolean {
  const prev = w.prev;
  if (!prev) return false;
  const a = prev.tok;
  const b = leaf.tok;
  if (b.kind === "punct" && [",", ")", "]", ";", "."].includes(b.text)) return false;
  if (a.kind === "punct" && ["(", "[", "."].includes(a.text)) return false;
  if (a.text === "::" || b.text === "::") return false;
  if (w.unary) return false;
  if (b.text === "(") {
    if (a.kind === "word") {
      const upper = keyword(a);
      return SPACE_BEFORE_PAREN.has(upper) || leaf.gap;
    }
    return a.kind === "op" || a.text === "," || leaf.gap;
  }
  if (isUnary(prev, leaf)) return true;
  if (b.text === "[" || a.text === ":" || b.text === ":") return leaf.gap;
  if (a.kind === "op" && b.kind === "op") return leaf.gap;
  if (b.kind === "string" && a.kind === "word" && !leaf.gap) return false;
  return true;
}

function emitNotes(w: Writer, notes: Note[]): void {
  for (const note of notes) {
    put(w, note.text, true);
    if (note.line) w.breakNext = true;
  }
}

function emit(w: Writer, leaf: Leaf): void {
  for (const note of leaf.lead) {
    const target = w.line ? w.cont : w.indent;
    if (w.line) newline(w, target);
    put(w, note.text, false);
    newline(w, target);
  }
  const space = needSpace(w, leaf);
  const unary = isUnary(w.prev, leaf);
  put(w, leaf.out, space);
  w.unary = unary;
  w.prev = leaf;
  emitNotes(w, leaf.trail);
}

// ---------------------------------------------------------------------------
// Layout

interface Clause {
  name: string;
  keyword: Leaf[];
  body: Node[];
}

interface Context {
  verb: string;
  columns: ReadonlySet<Group>;
}

function clauseLength(nodes: readonly Node[], i: number, ctx: Context): number {
  const node = nodes[i];
  if (!node || node.type !== "leaf") return 0;
  const w = word(node);
  const w2 = word(nodes[i + 1]);
  const prev = nodes[i - 1];
  const start = i === 0;
  const afterParen = !!prev && (prev.type === "paren" || isPunct(prev, ")"));
  switch (w) {
    case "SELECT":
    case "WHERE":
    case "HAVING":
    case "WINDOW":
    case "RETURNING":
    case "LIMIT":
    case "OFFSET":
    case "QUALIFY":
      return 1;
    case "FROM":
      return word(prev) === "DISTINCT" ? 0 : 1;
    case "FETCH":
      return w2 === "FIRST" || w2 === "NEXT" ? 1 : 0;
    case "GROUP":
    case "ORDER":
      return w2 === "BY" ? 2 : 0;
    case "UNION":
    case "INTERSECT":
    case "EXCEPT":
    case "MINUS":
      return w2 === "ALL" || w2 === "DISTINCT" ? 2 : 1;
    case "VALUES":
      // A clause after a table name or column list, not MySQL's VALUES(col) function.
      if (start) return 1;
      if (word(prev) === "DEFAULT" || nodes[i + 1]?.type !== "paren") return 0;
      return afterParen || (prev.type === "leaf" && ["word", "quoted"].includes(prev.tok.kind)) ? 1 : 0;
    case "SET":
      return start || ctx.verb === "UPDATE" ? 1 : 0;
    case "WITH":
      return start ? (w2 === "RECURSIVE" ? 2 : 1) : 0;
    case "INSERT":
      return start || afterParen ? (w2 === "INTO" ? 2 : 1) : 0;
    case "REPLACE":
      return (start || afterParen) && w2 === "INTO" ? 2 : 0;
    case "UPDATE":
      return start || afterParen ? 1 : 0;
    case "DELETE":
      return start || afterParen ? (w2 === "FROM" ? 2 : 1) : 0;
    case "MERGE":
      return start ? (w2 === "INTO" ? 2 : 1) : 0;
    case "ON":
      if (w2 === "CONFLICT") return 2;
      return w2 === "DUPLICATE" && word(nodes[i + 2]) === "KEY" && word(nodes[i + 3]) === "UPDATE" ? 4 : 0;
    default:
      return 0;
  }
}

function clausesOf(nodes: readonly Node[], ctx: Context): Clause[] {
  const clauses: Clause[] = [{ name: "", keyword: [], body: [] }];
  for (let i = 0; i < nodes.length; ) {
    const length = clauseLength(nodes, i, ctx);
    if (!length) {
      clauses[clauses.length - 1].body.push(nodes[i++]);
      continue;
    }
    const kw = nodes.slice(i, i + length) as Leaf[];
    const name = kw.map((leaf) => keyword(leaf.tok)).join(" ");
    if (["INSERT", "INSERT INTO", "UPDATE", "DELETE", "DELETE FROM", "MERGE", "MERGE INTO"].includes(name))
      ctx.verb = name.split(" ")[0];
    clauses.push({ name: name.startsWith("UNION") || name.startsWith("INTERSECT") || name.startsWith("EXCEPT") ? "SET-OP" : name, keyword: kw, body: [] });
    i += length;
  }
  return clauses[0].body.length ? clauses : clauses.slice(1);
}

function hasNotes(nodes: readonly Node[]): boolean {
  return nodes.some((node) =>
    node.type === "leaf"
      ? node.lead.length > 0 || node.trail.length > 0
      : hasNotes(node.open) || hasNotes(node.children) || hasNotes(node.close),
  );
}

/** Splits at top-level leaves matching `at`, keeping the separator leaf. */
function splitAt(nodes: readonly Node[], at: (node: Node, i: number) => boolean): { sep: Leaf | null; nodes: Node[] }[] {
  const parts: { sep: Leaf | null; nodes: Node[] }[] = [{ sep: null, nodes: [] }];
  nodes.forEach((node, i) => {
    if (node.type === "leaf" && at(node, i)) parts.push({ sep: node, nodes: [] });
    else parts[parts.length - 1].nodes.push(node);
  });
  return parts;
}

function inlineWidth(nodes: readonly Node[], ctx: Context): number | null {
  if (hasNotes(nodes)) return null;
  const w = writer();
  renderInline(w, nodes, ctx);
  const text = written(w);
  return text.includes("\n") ? null : text.length;
}

function renderInline(w: Writer, nodes: readonly Node[], ctx: Context): void {
  for (const node of nodes) {
    if (node.type === "leaf") emit(w, node);
    else if (node.type === "block") renderBlock(w, node, ctx);
    else renderParen(w, node, ctx);
  }
}

function isSubquery(group: Group): boolean {
  const first = group.children[0];
  if (!first) return false;
  if (first.type === "paren") return isSubquery(first);
  return SUBQUERY_STARTS.has(word(first));
}

function renderParen(w: Writer, group: Group, ctx: Context): void {
  const columns = ctx.columns.has(group);
  if (!columns && !isSubquery(group)) {
    group.open.forEach((leaf) => emit(w, leaf));
    renderInline(w, group.children, ctx);
    group.close.forEach((leaf) => emit(w, leaf));
    return;
  }
  const base = w.indent;
  const cont = w.cont;
  group.open.forEach((leaf) => emit(w, leaf));
  if (columns) {
    for (const part of splitAt(group.children, (n) => isPunct(n, ","))) {
      if (part.sep) emit(w, part.sep);
      newline(w, base + 1);
      w.cont = base + 2;
      renderInline(w, part.nodes, ctx);
    }
  } else {
    newline(w, base + 1);
    formatSequence(w, group.children, base + 1, { ...ctx, verb: "" });
  }
  newline(w, base);
  w.cont = cont;
  group.close.forEach((leaf) => emit(w, leaf));
}

function renderBlock(w: Writer, group: Group, ctx: Context): void {
  const base = w.indent;
  group.open.forEach((leaf) => emit(w, leaf));
  for (const part of splitAt(group.children, (n) => isPunct(n, ";"))) {
    if (part.sep) emit(w, part.sep);
    if (!part.nodes.length) continue;
    newline(w, base + 1);
    formatSequence(w, part.nodes, base + 1, { ...ctx, verb: "" });
  }
  newline(w, base);
  w.cont = base + 1;
  group.close.forEach((leaf) => emit(w, leaf));
}

function selectModifiers(body: readonly Node[]): number {
  let m = 0;
  while (m < body.length) {
    const w = word(body[m]);
    if (w === "DISTINCT" || w === "ALL") {
      m++;
      if (word(body[m]) === "ON" && body[m + 1]?.type === "paren") m += 2;
    } else if (w === "TOP") {
      m += 2;
      if (word(body[m]) === "PERCENT") m++;
      if (word(body[m]) === "WITH" && word(body[m + 1]) === "TIES") m += 2;
    } else break;
  }
  return Math.min(m, body.length);
}

function renderList(w: Writer, clause: Clause, indent: number, ctx: Context): void {
  const skip = clause.name === "SELECT" ? selectModifiers(clause.body) : 0;
  const head = [...clause.keyword, ...clause.body.slice(0, skip)];
  const body = clause.body.slice(skip);
  const headWidth = inlineWidth(head, ctx) ?? WIDTH;
  const bodyWidth = inlineWidth(body, ctx);
  renderInline(w, head, ctx);
  if (bodyWidth !== null && indent * 2 + headWidth + 1 + bodyWidth <= WIDTH) {
    renderInline(w, body, ctx);
    return;
  }
  for (const part of splitAt(body, (n) => isPunct(n, ","))) {
    if (part.sep) emit(w, part.sep);
    newline(w, indent + 1);
    w.cont = indent + 2;
    renderInline(w, part.nodes, ctx);
  }
}

function renderConditions(w: Writer, clause: Clause, indent: number, ctx: Context): void {
  let between = false;
  const parts = splitAt(clause.body, (node) => {
    const kw = word(node);
    if (kw === "BETWEEN") between = true;
    if (kw === "AND" && between) {
      between = false;
      return false;
    }
    return kw === "AND" || kw === "OR";
  });
  renderInline(w, clause.keyword, ctx);
  parts.forEach((part, i) => {
    if (i > 0) newline(w, indent + 1);
    if (part.sep) emit(w, part.sep);
    renderInline(w, part.nodes, ctx);
  });
}

function renderFrom(w: Writer, clause: Clause, indent: number, ctx: Context): void {
  const parts = splitAt(clause.body, (node, i) => {
    const kw = word(node);
    if (!JOIN_WORDS.has(kw) || JOIN_WORDS.has(word(clause.body[i - 1]))) return false;
    const next = clause.body[i + 1];
    if (!next || next.type !== "leaf") return false;
    return kw !== "OUTER" || ["APPLY", "JOIN"].includes(word(next));
  });
  renderInline(w, clause.keyword, ctx);
  parts.forEach((part, i) => {
    if (i > 0) newline(w, indent + 1);
    renderInline(w, part.sep ? [part.sep, ...part.nodes] : part.nodes, ctx);
  });
}

function renderWith(w: Writer, clause: Clause, indent: number, ctx: Context): void {
  renderInline(w, clause.keyword, ctx);
  splitAt(clause.body, (n) => isPunct(n, ",")).forEach((part) => {
    if (part.sep) {
      emit(w, part.sep);
      newline(w, indent);
    }
    renderInline(w, part.nodes, ctx);
  });
}

function formatSequence(w: Writer, nodes: readonly Node[], indent: number, ctx: Context): void {
  clausesOf(nodes, ctx).forEach((clause, i) => {
    if (i > 0) newline(w, indent);
    w.cont = indent + 1;
    if (LIST_CLAUSES.has(clause.name)) renderList(w, clause, indent, ctx);
    else if (clause.name === "WHERE" || clause.name === "HAVING") renderConditions(w, clause, indent, ctx);
    else if (clause.name === "FROM") renderFrom(w, clause, indent, ctx);
    else if (clause.name.startsWith("WITH")) renderWith(w, clause, indent, ctx);
    else renderInline(w, [...clause.keyword, ...clause.body], ctx);
  });
}

/** Paren group holding the column definitions of CREATE TABLE. */
function columnGroups(nodes: readonly Node[]): Set<Group> {
  const groups = new Set<Group>();
  if (word(nodes[0]) !== "CREATE") return groups;
  const table = nodes.findIndex((node) => word(node) === "TABLE");
  const group = table < 0 ? undefined : nodes.slice(table).find((node) => node.type === "paren");
  if (group && group.type === "paren") groups.add(group);
  return groups;
}

function formatSegment(split: Split, first: number, last: number): { text: string; lineComment: boolean } {
  const { leaves, tail } = leavesOf(split.tokens, first, last);
  const nodes = buildTree(leaves, split.blocks);
  const w = writer();
  formatSequence(w, nodes, 0, { verb: "", columns: columnGroups(nodes) });
  for (const note of tail) {
    if (w.line) newline(w, 0);
    put(w, note.text, false);
  }
  const lastLeaf = leaves[leaves.length - 1];
  const lineComment = tail.length ? tail[tail.length - 1].line : !!lastLeaf?.trail.some((n) => n.line);
  return { text: written(w), lineComment };
}

/** First token of `segment` that is not a comment trailing the previous terminator on its line. */
function ownStart(split: Split, segment: Segment, previousEnd: number): { start: number; carried: string[] } {
  const carried: string[] = [];
  let k = segment.first;
  for (; k <= segment.last; k++) {
    const token = split.tokens[k];
    if (token.kind === "space") {
      if (token.text.includes("\n")) break;
      continue;
    }
    if (token.kind !== "comment" || previousEnd < 0) break;
    carried.push(token.text);
  }
  while (k <= segment.last && split.tokens[k].kind === "space") k++;
  return { start: k, carried };
}

export function formatScript(engine: DatabaseEngine, sql: string): string {
  const split = splitSql(engine, sql, "statements");
  const items = [
    ...split.segments.map((segment) => ({ at: segment.first, segment })),
    ...split.directives.map((at) => ({ at, segment: null as Segment | null })),
  ].sort((a, b) => a.at - b.at);
  const out: { text: string; directive: boolean }[] = [];
  let previousEnd = -1;
  for (const item of items) {
    if (!item.segment) {
      out.push({ text: split.tokens[item.at].text.trim(), directive: true });
      previousEnd = -1;
      continue;
    }
    const segment = item.segment;
    const gapBefore = previousEnd >= 0 && !sql.slice(previousEnd, segment.from).includes("\n");
    const { start, carried } = ownStart(split, segment, gapBefore ? previousEnd : -1);
    if (carried.length && out.length) out[out.length - 1].text += " " + carried.join(" ");
    previousEnd = -1;
    if (start <= segment.last) {
      const { text, lineComment } = formatSegment(split, start, segment.last);
      const terminator = segment.terminator === undefined ? "" : split.tokens[segment.terminator].text;
      out.push({ text: text + (terminator && lineComment ? "\n" : "") + terminator, directive: false });
    }
    if (segment.terminator !== undefined) previousEnd = split.tokens[segment.terminator].to;
  }
  const text = out
    .map((part, i) => (i === 0 ? "" : part.directive || out[i - 1].directive ? "\n" : "\n\n") + part.text)
    .join("");
  return text + (text && /\n\s*$/.test(sql) ? "\n" : "");
}
