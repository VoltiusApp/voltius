// Small statement builders for explorer actions: truncate/drop/rename/
// duplicate and ready-to-edit SELECT/INSERT/UPDATE/DELETE templates.
import type {
  DatabaseEngine,
  DbObject,
  ObjectKind,
  ObjectRef,
  TableAction,
} from "../types.ts";
import { isMysqlLike, qualified, quote, stringLiteral } from "./shared.ts";

export function qualifiedName(
  engine: DatabaseEngine,
  ref: { schema: string; name: string },
): string {
  return qualified(engine, ref.schema, ref.name);
}

const DROP_KEYWORD: Record<ObjectKind, string> = {
  table: "TABLE",
  view: "VIEW",
  "materialized-view": "MATERIALIZED VIEW",
  function: "FUNCTION",
  procedure: "PROCEDURE",
  trigger: "TRIGGER",
  sequence: "SEQUENCE",
};

/** PostgreSQL addresses triggers through their table (DbObject.parent). */
function pgTriggerTarget(ref: ObjectRef): string {
  const parent = (ref as Partial<DbObject>).parent;
  if (!parent) throw new Error("The table of trigger " + ref.name + " is unknown");
  return quote("postgresql", ref.name) + " ON " + qualified("postgresql", ref.schema, parent);
}

function dropStatement(engine: DatabaseEngine, ref: ObjectRef): string {
  if (ref.kind === "materialized-view" && engine !== "postgresql")
    throw new Error("Materialized views exist only in PostgreSQL");
  if (ref.kind === "trigger" && engine === "postgresql") return "DROP TRIGGER " + pgTriggerTarget(ref);
  return "DROP " + DROP_KEYWORD[ref.kind] + " " + qualifiedName(engine, ref);
}

function renameStatement(engine: DatabaseEngine, ref: ObjectRef, to: string): string {
  const target = qualifiedName(engine, ref);
  switch (engine) {
    case "postgresql":
      if (ref.kind === "trigger") return "ALTER TRIGGER " + pgTriggerTarget(ref) + " RENAME TO " + quote(engine, to);
      return "ALTER " + DROP_KEYWORD[ref.kind] + " " + target + " RENAME TO " + quote(engine, to);
    case "sqlserver":
      return "EXEC sp_rename " + stringLiteral(engine, target) + ", " + stringLiteral(engine, to);
    case "sqlite":
      if (ref.kind !== "table") throw new Error("SQLite can only rename tables");
      return "ALTER TABLE " + target + " RENAME TO " + quote(engine, to);
    default:
      if (ref.kind !== "table" && ref.kind !== "view")
        throw new Error("MySQL and MariaDB can only rename tables and views");
      return "RENAME TABLE " + target + " TO " + qualified(engine, ref.schema, to);
  }
}

function duplicateStatements(engine: DatabaseEngine, ref: ObjectRef, to: string, withData: boolean): string[] {
  if (ref.kind !== "table") throw new Error("Only tables can be duplicated");
  const source = qualifiedName(engine, ref);
  const target = qualified(engine, ref.schema, to);
  switch (engine) {
    case "postgresql":
      return [
        "CREATE TABLE " + target + " (LIKE " + source + " INCLUDING ALL)",
        ...(withData ? ["INSERT INTO " + target + " OVERRIDING SYSTEM VALUE SELECT * FROM " + source] : []),
      ];
    case "sqlserver":
      return ["SELECT * INTO " + target + " FROM " + source + (withData ? "" : " WHERE 1 = 0")];
    case "sqlite":
      return ["CREATE TABLE " + target + " AS SELECT * FROM " + source + (withData ? "" : " WHERE 0")];
    default:
      return [
        "CREATE TABLE " + target + " LIKE " + source,
        ...(withData ? ["INSERT INTO " + target + " SELECT * FROM " + source] : []),
      ];
  }
}

export function tableActionStatements(
  engine: DatabaseEngine,
  ref: ObjectRef,
  action: TableAction,
): string[] {
  switch (action.kind) {
    case "truncate":
      if (ref.kind !== "table") throw new Error("Only tables can be truncated");
      return [(engine === "sqlite" ? "DELETE FROM " : "TRUNCATE TABLE ") + qualifiedName(engine, ref)];
    case "drop":
      return [dropStatement(engine, ref)];
    case "rename":
      return [renameStatement(engine, ref, action.to)];
    case "duplicate":
      return duplicateStatements(engine, ref, action.to, action.withData);
  }
}

/** `:name` placeholders the query tab can prompt for. */
function parameterNames(columns: readonly string[]): string[] {
  const used = new Set<string>();
  return columns.map((column) => {
    const base = column.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=\d)/, "p_") || "p";
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = base + "_" + i;
    used.add(name.toLowerCase());
    return ":" + name;
  });
}

export function sqlTemplate(
  engine: DatabaseEngine,
  ref: ObjectRef,
  columns: string[],
  kind: "select" | "insert" | "update" | "delete" | "count",
): string {
  const target = qualifiedName(engine, ref);
  const names = columns.map((c) => quote(engine, c));
  const params = parameterNames(columns);
  const where = names.length ? "WHERE " + names[0] + " = " + params[0] : "WHERE 1 = 0";
  switch (kind) {
    case "select": {
      const list = names.length ? names.join(",\n       ") : "*";
      return engine === "sqlserver"
        ? "SELECT TOP (100) " + list + "\nFROM " + target + ";"
        : "SELECT " + list + "\nFROM " + target + "\nLIMIT 100;";
    }
    case "count":
      return "SELECT COUNT(*)\nFROM " + target + ";";
    case "insert":
      if (!names.length)
        return "INSERT INTO " + target + (isMysqlLike(engine) ? " () VALUES ();" : " DEFAULT VALUES;");
      return "INSERT INTO " + target + " (" + names.join(", ") + ")\nVALUES (" + params.join(", ") + ");";
    case "update": {
      const set = names.length > 1 ? names.slice(1) : names;
      const values = names.length > 1 ? params.slice(1) : params;
      const assignments = set.length ? set.map((n, i) => n + " = " + values[i]).join(",\n    ") : "";
      return "UPDATE " + target + "\nSET " + assignments + "\n" + where + ";";
    }
    case "delete":
      return "DELETE FROM " + target + "\n" + where + ";";
  }
}
