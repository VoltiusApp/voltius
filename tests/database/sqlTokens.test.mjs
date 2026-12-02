// Shared lexer helpers and the metadata adapters built on them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coarseKind, isKeyword, lex, unquote } from "../../src/lib/database/sql/lexer.ts";
import {
  assertFragment,
  mentionsIdentifier,
  parseSqliteTable,
  sqliteTriggerHeader,
  tokenize,
} from "../../src/lib/database/metadata/sqlTokens.ts";

const words = (dialect, sql) => lex(dialect, sql).filter((t) => t.kind === "word").map((t) => t.text);
const only = (dialect, sql) => lex(dialect, sql)[0];

test("non-ASCII identifiers stay one word, combining marks included", () => {
  assert.deepEqual(words("postgresql", "SELECT नाम, naïve, 名前, café FROM t"), [
    "SELECT", "नाम", "naïve", "名前", "café", "FROM", "t",
  ]);
  assert.deepEqual(words("sqlite", "x y"), ["x", "y"], "non-breaking space still separates");
  assert.deepEqual(words("mysql", "1नाम"), ["1नाम"], "digit-led MySQL identifier");
});

test("E'' backslash escapes apply to PostgreSQL only", () => {
  assert.equal(only("postgresql", "E'a\\'b'").text, "E'a\\'b'");
  assert.equal(only("generic", "E'a\\'b'").text, "E'a\\'b'");
  for (const dialect of ["sqlserver", "sqlite"]) {
    assert.equal(only(dialect, "E'a\\'b'").text, "E'a\\'", dialect);
  }
});

test("unquote strips quotes and collapses doubled closers", () => {
  const value = (dialect, sql) => unquote(only(dialect, sql));
  assert.equal(value("postgresql", '"a""b"'), 'a"b');
  assert.equal(value("mysql", "`a``b`"), "a`b");
  assert.equal(value("sqlserver", "[a]]b]"), "a]b");
  assert.equal(value("sqlite", "'it''s'"), "it's");
  assert.equal(value("sqlserver", "N'x''y'"), "x'y");
  assert.equal(value("postgresql", "plain"), "plain");
  assert.equal(value("postgresql", '"open""'), 'open"', "unterminated keeps the doubled quote escaped");
  assert.equal(value("sqlite", "[open"), "open");
  assert.equal(unquote({ text: "[x]" }), "x");
});

test("isKeyword and coarseKind classify lexer tokens", () => {
  const [select, , star] = lex("postgresql", "select *");
  assert.equal(isKeyword(select, "FROM", "SELECT"), true);
  assert.equal(isKeyword(star, "*"), false);
  assert.equal(isKeyword(undefined, "SELECT"), false);
  assert.deepEqual(
    ["exec", "dollar", "op", "param", "variable", "directive", "delimiter"].map(coarseKind),
    ["comment", "string", "punct", "punct", "punct", "punct", "punct"],
  );
});

test("metadata tokenize reports positions and throws on unterminated text", () => {
  assert.deepEqual(
    tokenize("a [b c] -- x").map((t) => [t.kind, t.text, t.start]),
    [["word", "a", 0], ["space", " ", 1], ["quoted", "[b c]", 2], ["space", " ", 7], ["comment", "-- x", 8]],
  );
  for (const open of ["'x", '"x', "[x", "`x", "/* x"]) assert.throws(() => tokenize(open), /Unterminated/, open);
});

test("assertFragment follows the engine's quoting and comment rules", () => {
  const ok = (engine, value) => assert.equal(assertFragment(engine, value, "V"), value.trim(), engine + " " + value);
  const bad = (engine, value, message) => assert.throws(() => assertFragment(engine, value, "V"), message, engine + " " + value);
  ok("postgresql", "numeric(10, 2)");
  ok("postgresql", "E'it''s'");
  ok("mysql", "'it''s'");
  ok("mysql", "1--1");
  ok("sqlserver", "[a;b]");
  bad("postgresql", "[a;b]", /';'/);
  bad("postgresql", "'x", /unterminated/);
  bad("postgresql", "(a", /unbalanced/);
  bad("sqlserver", "E'\\'; DROP TABLE t; --'", /backslash-escaped quotes/);
  bad("mysql", "int # note", /comments/);
  bad("mysql", "/*! 1 */", /comments/);
  bad("sqlserver", "int\nGO", /GO lines/);
  bad("mariadb", "int\nDELIMITER //", /DELIMITER lines/);
  bad("sqlite", "f(a", /unbalanced/);
  bad("sqlite", "a, b", /top-level ','/);
});

test("assertFragment refuses backslash-escaped quotes and dollar quoting for every engine", () => {
  const ok = (engine, value) => assert.equal(assertFragment(engine, value, "V"), value.trim(), engine + " " + value);
  const bad = (engine, value, message) => assert.throws(() => assertFragment(engine, value, "V"), message, engine + " " + value);
  const engines = ["postgresql", "mysql", "mariadb", "sqlserver", "sqlite"];
  for (const engine of engines) {
    // Their extent depends on NO_BACKSLASH_ESCAPES / standard_conforming_strings.
    bad(engine, "'a\\'", /backslash-escaped quotes/);
    bad(engine, "x = 'it\\'s'", /backslash-escaped quotes/);
    bad(engine, 'x = "a\\""', /backslash-escaped quotes/);
    bad(engine, "x = `a\\`", /backslash-escaped quotes/);
    bad(engine, "x = 'c:\\\\'", /backslash-escaped quotes/);
    bad(engine, "x = $$a$$", /dollar-quoted/);
    bad(engine, "x = $tag$a$tag$", /dollar-quoted/);
    bad(engine, "$$", /dollar-quoted/);
    bad(engine, "1$$", /dollar-quoted/);
    bad(engine, "x = '$$'", /dollar-quoted/);
    // Lone backslashes and dollars that continue an identifier stay allowed.
    ok(engine, "x LIKE 'a\\b'");
    ok(engine, "price$usd$ > 0");
    ok(engine, "x = '$5' OR $1 = 2");
  }
  // Quoting that would hide a `;` from the engine's own lexer.
  bad("mysql", "'a\\';b'", /backslash-escaped quotes/);
  bad("mysql", '"a\\";b"', /backslash-escaped quotes/);
  bad("postgresql", "E'it\\'s'", /backslash-escaped quotes/);
  bad("postgresql", "$$a;b$$", /dollar-quoted/);
  bad("postgresql", "$q$a;b$q$", /dollar-quoted/);
  bad("mysql", "'x\\' OR 1 = 1", /backslash-escaped quotes/);
});

test("parseSqliteTable reads quoted, bracketed and non-ASCII names", () => {
  const extras = parseSqliteTable(
    'CREATE TABLE t ("a""b" TEXT COLLATE "NO""CASE", [c]]d] INT /* (, */, `e``f` INT -- ),\n,' +
      " नाम TEXT COLLATE NOCASE, g INT AS (\"a\"\"b\" || 'x,y') STORED," +
      " CONSTRAINT [fk x] FOREIGN KEY ([c]]d], `e``f`) REFERENCES p (x, y)) STRICT",
  );
  assert.deepEqual(extras.columns.map((c) => c.name), ['a"b', "c]d", "e`f", "नाम", "g"]);
  assert.equal(extras.columns[0].collation, 'NO"CASE');
  assert.equal(extras.columns[3].collation, "NOCASE");
  assert.deepEqual(extras.columns[4].generated, { expression: "\"a\"\"b\" || 'x,y'", stored: true });
  assert.deepEqual(extras.foreignKeyNames, [{ name: "fk x", columns: ["c]d", "e`f"] }]);
  assert.deepEqual(extras.options, ["STRICT"]);
  assert.deepEqual(parseSqliteTable("CREATE TABLE t (a TEXT DEFAULT 'open").columns, []);
});

test("sqliteTriggerHeader and mentionsIdentifier skip comments and quotes", () => {
  assert.deepEqual(sqliteTriggerHeader("CREATE TRIGGER /* AFTER */ t INSTEAD OF DELETE ON v BEGIN SELECT 1; END"), {
    timing: "INSTEAD OF",
    events: "DELETE",
  });
  assert.equal(mentionsIdentifier('CHECK ("a""b" > 0)', 'a"b'), true);
  assert.equal(mentionsIdentifier("CHECK ([qty]>(0))", "QTY"), true);
  assert.equal(mentionsIdentifier("CHECK (x = 'qty' /* qty */)", "qty"), false);
  assert.equal(mentionsIdentifier("CHECK (qty(1) > 0)", "qty"), false, "function call");
  assert.equal(mentionsIdentifier("CHECK (x = 'open", "x"), true, "unparsable text is assumed to mention it");
});
