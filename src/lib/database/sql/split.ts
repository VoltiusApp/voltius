// Statement and batch boundaries on top of the lexer. Understands
// BEGIN ... END bodies (procedures, triggers, T-SQL blocks, BEGIN ATOMIC),
// MySQL DELIMITER directives and SQL Server GO lines.
import type { DatabaseEngine } from "../gridEdits.ts";
import { keyword, lex, type Token } from "./lexer.ts";

export interface Segment {
  /** First and last non-whitespace token (comments included). */
  first: number;
  last: number;
  from: number;
  to: number;
  /** False for comment-only segments. */
  hasCode: boolean;
  /** Token index of the `;` or custom delimiter that ended the segment. */
  terminator?: number;
}

export interface Split {
  tokens: Token[];
  segments: Segment[];
  /** Token indexes of GO / DELIMITER directive lines. */
  directives: number[];
  /** Opening BEGIN token index → closing END token index of each block. */
  blocks: Map<number, number>;
  /** First problem a strict caller must reject (unterminated text, GO n, bad DELIMITER). */
  problem: string | null;
}

/**
 * "statements": every statement on its own (SQL Server also splits on `;`,
 * except batches that declare variables or define a module).
 * "batches": SQL Server returns whole GO batches; other engines as above.
 */
export type SplitMode = "statements" | "batches";

const ROUTINES = new Set(["PROCEDURE", "FUNCTION", "TRIGGER", "EVENT"]);
const TSQL_MODULES = new Set(["PROC", "PROCEDURE", "FUNCTION", "TRIGGER", "VIEW"]);
const TSQL_NOT_BLOCK = new Set(["TRAN", "TRANSACTION", "DISTRIBUTED", "DIALOG", "CONVERSATION"]);
const END_OF_OTHER = new Set(["IF", "LOOP", "WHILE", "REPEAT", "CONVERSATION"]);
const END_COMPANION = new Set(["CASE", "TRY", "CATCH"]);

interface StatementState {
  words: number;
  first: string;
  routine: boolean;
  /** T-SQL: `;` no longer separates statements until the batch ends. */
  noSplit: boolean;
  stack: ("block" | "case")[];
  opens: number[];
  skip: number;
}

function freshState(): StatementState {
  return { words: 0, first: "", routine: false, noSplit: false, stack: [], opens: [], skip: -1 };
}

function nextCode(tokens: readonly Token[], from: number): number {
  for (let k = from + 1; k < tokens.length; k++) {
    const kind = tokens[k].kind;
    if (kind !== "space" && kind !== "comment") return k;
  }
  return -1;
}

export function splitSql(engine: DatabaseEngine, sql: string, mode: SplitMode): Split {
  const tokens = lex(engine, sql);
  const tsql = engine === "sqlserver";
  const semicolons = !(tsql && mode === "batches");
  const result: Split = { tokens, segments: [], directives: [], blocks: new Map(), problem: null };
  const note = (problem: string) => {
    if (result.problem === null) result.problem = problem;
  };
  let first = -1;
  let last = -1;
  let hasCode = false;
  let custom = false;
  let state = freshState();
  const close = (terminator?: number) => {
    if (first >= 0)
      result.segments.push({
        first,
        last,
        from: tokens[first].from,
        to: tokens[last].to,
        hasCode,
        ...(terminator === undefined ? {} : { terminator }),
      });
    first = -1;
    last = -1;
    hasCode = false;
    state = freshState();
  };
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k];
    if (token.open) note("Unterminated quoted value or comment in SQL script");
    if (token.kind === "directive") {
      if (token.directive === "GO" && token.value) note("GO repeat counts are unsupported");
      if (token.directive === "DELIMITER") {
        if (!token.value || hasCode) note("Invalid DELIMITER directive");
        if (token.value) custom = token.value !== ";";
      }
      close();
      result.directives.push(k);
      continue;
    }
    if (token.kind === "delimiter") {
      close(k);
      continue;
    }
    if (token.kind === "space") continue;
    const splits =
      token.kind === "punct" &&
      token.text === ";" &&
      semicolons &&
      !custom &&
      !state.noSplit &&
      !state.stack.includes("block");
    if (splits) {
      close(k);
      continue;
    }
    if (first < 0) first = k;
    last = k;
    if (token.kind === "comment") continue;
    hasCode = true;
    track(engine, tokens, k, state, result.blocks);
  }
  close();
  return result;
}

/** Updates block nesting and statement flags for one code token. */
function track(
  engine: DatabaseEngine,
  tokens: readonly Token[],
  k: number,
  state: StatementState,
  blocks: Map<number, number>,
): void {
  const word = keyword(tokens[k]);
  const index = state.words++;
  if (index === 0) state.first = word;
  const definition = state.first === "CREATE" || state.first === "ALTER";
  if (definition && ROUTINES.has(word)) state.routine = true;
  if (engine === "sqlserver") {
    if (index === 0 && word === "DECLARE") state.noSplit = true;
    if (definition && index <= 3 && TSQL_MODULES.has(word)) state.noSplit = true;
  }
  if (k === state.skip || !word) return;
  const after = nextCode(tokens, k);
  const following = after < 0 ? "" : keyword(tokens[after]);
  if (word === "BEGIN") {
    if (!opensBlock(engine, state, index, following)) return;
    state.stack.push("block");
    state.opens.push(k);
    if (following === "TRY" || following === "CATCH") state.skip = after;
  } else if (word === "CASE") {
    state.stack.push("case");
  } else if (word === "END") {
    if (END_OF_OTHER.has(following)) {
      state.skip = after;
      return;
    }
    const top = state.stack.pop();
    if (top === "block") {
      const open = state.opens.pop();
      if (open !== undefined) blocks.set(open, k);
    }
    if (top && END_COMPANION.has(following)) state.skip = after;
  }
}

function opensBlock(
  engine: DatabaseEngine,
  state: StatementState,
  index: number,
  following: string,
): boolean {
  const nested = state.stack.includes("block");
  switch (engine) {
    case "sqlserver":
      return !TSQL_NOT_BLOCK.has(following);
    case "postgresql":
      return following === "ATOMIC";
    case "sqlite":
      return state.routine || nested;
    default:
      return state.routine || nested || (index === 0 && following === "NOT");
  }
}
