// Structural view of the shared SQL lexer for editor features (completion
// aliases, editable-result detection). Skips whitespace and comments, keeps
// positions.
import { coarseKind, lex, unquote, type CoarseKind } from "@/lib/database/sql/lexer";
import type { DatabaseEngine } from "@/lib/database/types";

export { isKeyword as isWord } from "@/lib/database/sql/lexer";

export type TokenKind = Exclude<CoarseKind, "space" | "comment">;

export interface Token {
  kind: TokenKind;
  /** Source text of the token. */
  text: string;
  /** Identifier value: unquoted for quoted identifiers, as written for words. */
  value: string;
  from: number;
  to: number;
}

/** Tokens of `sql` without whitespace and comments (MySQL `/*! *\/` included). */
export function tokenize(sql: string, engine: DatabaseEngine): Token[] {
  const tokens: Token[] = [];
  for (const token of lex(engine, sql)) {
    const kind = coarseKind(token.kind);
    if (kind === "space" || kind === "comment") continue;
    const value = kind === "quoted" ? unquote(token) : token.text;
    tokens.push({ kind, text: token.text, value, from: token.from, to: token.to });
  }
  return tokens;
}

export function isIdentifier(token: Token | undefined): token is Token {
  return !!token && (token.kind === "word" || token.kind === "quoted");
}

/**
 * Identifier as the server stores it: PostgreSQL folds unquoted names to lower
 * case; other engines keep them (and compare case-insensitively).
 */
export function identifierValue(engine: DatabaseEngine, token: Token): string {
  if (token.kind === "quoted") return token.value;
  return engine === "postgresql" ? token.value.toLowerCase() : token.value;
}

export interface QualifiedName {
  parts: string[];
  /** Index of the first token after the name. */
  next: number;
}

/** Reads `a.b.c` (identifiers separated by dots) starting at `start`. */
export function readQualifiedName(
  engine: DatabaseEngine,
  tokens: Token[],
  start: number,
): QualifiedName | null {
  if (!isIdentifier(tokens[start])) return null;
  const parts = [identifierValue(engine, tokens[start])];
  let i = start + 1;
  while (tokens[i]?.text === "." && isIdentifier(tokens[i + 1])) {
    parts.push(identifierValue(engine, tokens[i + 1]));
    i += 2;
  }
  return { parts, next: i };
}
