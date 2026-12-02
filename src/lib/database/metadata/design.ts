// Visual table designer: DDL for changes to an existing table (server
// engines here, SQLite in sqliteDesign.ts), CREATE TABLE for new tables and
// the type suggestions.
import type {
  DatabaseEngine,
  DesignChange,
  ObjectRef,
  TableDetails,
} from "../types.ts";
import {
  columnFromDraft,
  columnFromInfo,
  columnSql,
  commentStatements,
  createIndexSql,
  defaultSql,
  foreignKeyClause,
  primaryKeyClause,
  sqlServerDropDefault,
  typeSql,
  type ModelColumn,
} from "./ddlParts.ts";
import { sqliteDesignStatements } from "./sqliteDesign.ts";
import { applyChange, emptyModel, renderModel } from "./tableModel.ts";
import { qualified, quote, stringLiteral } from "./shared.ts";

interface DesignState {
  name: string;
  columns: ModelColumn[];
  primaryKeyName: string | null;
  hasPrimaryKey: boolean;
}

type ServerEngine = Exclude<DatabaseEngine, "sqlite">;

function initialState(engine: DatabaseEngine, table: ObjectRef, current: TableDetails): DesignState {
  const primary =
    current.constraints.find((c) => c.type === "primary")?.name ??
    current.indexes.find((i) => i.primary)?.name ??
    null;
  return {
    name: table.name,
    columns: current.columns.map((c) => columnFromInfo(engine, c)),
    primaryKeyName: primary,
    hasPrimaryKey: current.primaryKey.length > 0,
  };
}

function column(state: DesignState, name: string): ModelColumn {
  const found = state.columns.find((c) => c.name === name);
  if (!found) throw new Error("Column " + name + " does not exist");
  return found;
}

/** Columns flagged as primary key while being added extend the key. */
export function withPrimaryKeyChanges(changes: readonly DesignChange[], current: TableDetails): DesignChange[] {
  if (changes.some((c) => c.kind === "set-primary-key")) return [...changes];
  const keyed = changes.filter((c) => c.kind === "add-column" && c.column.primaryKey);
  if (!keyed.length) return [...changes];
  const last = changes.lastIndexOf(keyed[keyed.length - 1]);
  const columns = [
    ...current.primaryKey,
    ...keyed.map((c) => (c.kind === "add-column" ? c.column.name : "")),
  ];
  return [...changes.slice(0, last + 1), { kind: "set-primary-key", columns }, ...changes.slice(last + 1)];
}

/** Validated user input merged into an existing column, rendered as trusted text. */
function alteredColumn(engine: DatabaseEngine, base: ModelColumn, change: Extract<DesignChange, { kind: "alter-column" }>): ModelColumn {
  if (change.type !== undefined) typeSql(engine, change.type);
  if (change.defaultValue) defaultSql(engine, change.defaultValue);
  return {
    ...base,
    ...(change.type !== undefined ? { type: change.type, collation: null } : {}),
    ...(change.nullable !== undefined ? { nullable: change.nullable } : {}),
    ...(change.defaultValue !== undefined ? { defaultValue: change.defaultValue || null } : {}),
    ...(change.comment !== undefined ? { comment: change.comment } : {}),
  };
}

function nextState(state: DesignState, change: DesignChange, engine: DatabaseEngine): DesignState {
  switch (change.kind) {
    case "add-column":
      return { ...state, columns: [...state.columns, columnFromDraft(change.column)] };
    case "drop-column":
      return { ...state, columns: state.columns.filter((c) => c.name !== change.column) };
    case "rename-column":
      return { ...state, columns: state.columns.map((c) => (c.name === change.column ? { ...c, name: change.to } : c)) };
    case "alter-column":
      return {
        ...state,
        columns: state.columns.map((c) => (c.name === change.column ? alteredColumn(engine, c, change) : c)),
      };
    case "set-primary-key":
      return {
        ...state,
        hasPrimaryKey: change.columns.length > 0,
        primaryKeyName: change.columns.length
          ? change.constraintName ?? (engine === "sqlserver" ? "PK_" + state.name : engine === "postgresql" ? state.name + "_pkey" : "PRIMARY")
          : null,
      };
    case "rename-table":
      return { ...state, name: change.to };
    case "drop-index":
      return change.name === state.primaryKeyName
        ? { ...state, hasPrimaryKey: false, primaryKeyName: null }
        : state;
    default:
      return state;
  }
}

const CONSTRAINT_INDEX = new Set(["primary", "unique", "exclusion"]);

function pgChange(schema: string, state: DesignState, change: DesignChange, current: TableDetails): string[] {
  const e = "postgresql";
  const t = "ALTER TABLE " + qualified(e, schema, state.name);
  switch (change.kind) {
    case "add-column":
      return [t + " ADD COLUMN " + columnSql(e, columnFromDraft(change.column)), ...(change.column.comment ? commentStatements(e, schema, state.name, change.column.name, change.column.comment) : [])];
    case "drop-column":
      return [t + " DROP COLUMN " + quote(e, change.column)];
    case "rename-column":
      return [t + " RENAME COLUMN " + quote(e, change.column) + " TO " + quote(e, change.to)];
    case "alter-column": {
      const c = quote(e, change.column);
      const out: string[] = [];
      if (change.type !== undefined) {
        const type = typeSql(e, change.type);
        out.push(t + " ALTER COLUMN " + c + " TYPE " + type + " USING " + c + "::" + type);
      }
      if (change.nullable !== undefined) out.push(t + " ALTER COLUMN " + c + (change.nullable ? " DROP NOT NULL" : " SET NOT NULL"));
      if (change.defaultValue !== undefined)
        out.push(t + " ALTER COLUMN " + c + (change.defaultValue ? " SET DEFAULT " + defaultSql(e, change.defaultValue) : " DROP DEFAULT"));
      if (change.comment !== undefined) out.push(...commentStatements(e, schema, state.name, change.column, change.comment));
      return out;
    }
    case "drop-index":
      return current.constraints.some((c) => c.name === change.name && CONSTRAINT_INDEX.has(c.type))
        ? [t + " DROP CONSTRAINT " + quote(e, change.name)]
        : ["DROP INDEX " + qualified(e, schema, change.name)];
    case "drop-foreign-key":
      return [t + " DROP CONSTRAINT " + quote(e, change.name)];
    case "set-primary-key":
      return [
        ...(state.hasPrimaryKey && state.primaryKeyName ? [t + " DROP CONSTRAINT " + quote(e, state.primaryKeyName)] : []),
        ...(change.columns.length ? [t + " ADD " + primaryKeyClause(e, change.columns, change.constraintName)] : []),
      ];
    case "rename-table":
      return [t + " RENAME TO " + quote(e, change.to)];
    default:
      return sharedChange(e, schema, state, change);
  }
}

function sqlServerChange(schema: string, state: DesignState, change: DesignChange, current: TableDetails): string[] {
  const e = "sqlserver";
  const target = qualified(e, schema, state.name);
  const t = "ALTER TABLE " + target;
  const lit = (value: string) => stringLiteral(e, value);
  switch (change.kind) {
    case "add-column":
      return [t + " ADD " + columnSql(e, columnFromDraft(change.column)), ...(change.column.comment ? commentStatements(e, schema, state.name, change.column.name, change.column.comment) : [])];
    case "drop-column":
      return [sqlServerDropDefault(schema, state.name, change.column), t + " DROP COLUMN " + quote(e, change.column)];
    case "rename-column":
      return ["EXEC sp_rename " + lit(target + "." + quote(e, change.column)) + ", " + lit(change.to) + ", 'COLUMN'"];
    case "alter-column": {
      const c = quote(e, change.column);
      const merged = alteredColumn(e, column(state, change.column), change);
      const out: string[] = [];
      if (change.type !== undefined || change.nullable !== undefined)
        out.push(t + " ALTER COLUMN " + c + " " + merged.type.trim() + (merged.nullable ? " NULL" : " NOT NULL"));
      if (change.defaultValue !== undefined) {
        out.push(sqlServerDropDefault(schema, state.name, change.column));
        if (change.defaultValue) out.push(t + " ADD DEFAULT " + defaultSql(e, change.defaultValue) + " FOR " + c);
      }
      if (change.comment !== undefined) out.push(...commentStatements(e, schema, state.name, change.column, change.comment));
      return out;
    }
    case "drop-index":
      return current.constraints.some((c) => c.name === change.name && CONSTRAINT_INDEX.has(c.type))
        ? [t + " DROP CONSTRAINT " + quote(e, change.name)]
        : ["DROP INDEX " + quote(e, change.name) + " ON " + target];
    case "drop-foreign-key":
      return [t + " DROP CONSTRAINT " + quote(e, change.name)];
    case "set-primary-key":
      return [
        ...(state.hasPrimaryKey && state.primaryKeyName ? [t + " DROP CONSTRAINT " + quote(e, state.primaryKeyName)] : []),
        ...(change.columns.length
          ? [t + " ADD " + primaryKeyClause(e, change.columns, change.constraintName ?? "PK_" + state.name)]
          : []),
      ];
    case "rename-table":
      return ["EXEC sp_rename " + lit(target) + ", " + lit(change.to)];
    default:
      return sharedChange(e, schema, state, change);
  }
}

function mysqlPrimaryKey(engine: DatabaseEngine, state: DesignState, columns: readonly string[]): string[] {
  return [
    ...(state.hasPrimaryKey ? ["DROP PRIMARY KEY"] : []),
    ...(columns.length ? ["ADD " + primaryKeyClause(engine, columns)] : []),
  ];
}

function mysqlChange(engine: DatabaseEngine, schema: string, state: DesignState, change: DesignChange): string[] {
  const t = "ALTER TABLE " + qualified(engine, schema, state.name);
  switch (change.kind) {
    case "add-column":
      return [t + " ADD COLUMN " + columnSql(engine, columnFromDraft(change.column))];
    case "drop-column":
      return [t + " DROP COLUMN " + quote(engine, change.column)];
    case "rename-column":
      return [t + " RENAME COLUMN " + quote(engine, change.column) + " TO " + quote(engine, change.to)];
    case "alter-column": {
      const c = quote(engine, change.column);
      const defaultOnly = change.type === undefined && change.nullable === undefined && change.comment === undefined;
      if (defaultOnly && change.defaultValue !== undefined)
        return [t + " ALTER COLUMN " + c + (change.defaultValue ? " SET DEFAULT " + defaultSql(engine, change.defaultValue) : " DROP DEFAULT")];
      const merged = alteredColumn(engine, column(state, change.column), change);
      return [t + " MODIFY COLUMN " + columnSql(engine, merged, false, true)];
    }
    case "drop-index":
      return change.name === "PRIMARY"
        ? [t + " DROP PRIMARY KEY"]
        : ["DROP INDEX " + quote(engine, change.name) + " ON " + qualified(engine, schema, state.name)];
    case "drop-foreign-key":
      return [t + " DROP FOREIGN KEY " + quote(engine, change.name)];
    case "set-primary-key": {
      const parts = mysqlPrimaryKey(engine, state, change.columns);
      return parts.length ? [t + " " + parts.join(", ")] : [];
    }
    case "rename-table":
      return ["RENAME TABLE " + qualified(engine, schema, state.name) + " TO " + qualified(engine, schema, change.to)];
    case "table-comment":
      return [t + " COMMENT = " + stringLiteral(engine, change.comment ?? "")];
    default:
      return sharedChange(engine, schema, state, change);
  }
}

/** Changes spelled the same way on every server engine. */
function sharedChange(engine: DatabaseEngine, schema: string, state: DesignState, change: DesignChange): string[] {
  const t = "ALTER TABLE " + qualified(engine, schema, state.name);
  switch (change.kind) {
    case "add-index":
      return [createIndexSql(engine, schema, state.name, change)];
    case "add-foreign-key":
      return [t + " ADD " + foreignKeyClause(engine, change)];
    case "table-comment":
      return commentStatements(engine, schema, state.name, null, change.comment);
    default:
      return [];
  }
}

const KEY_RUN = new Set(["add-column", "drop-column", "set-primary-key"]);

/**
 * MySQL validates every statement on its own: an AUTO_INCREMENT column must
 * stay a key, so dropping/replacing the key and adding/dropping the columns
 * around it must happen in ONE ALTER TABLE (applied atomically). Returns the
 * end of such a run starting at `start`, or `start` when there is none.
 */
function mysqlKeyRunEnd(list: readonly DesignChange[], start: number): number {
  let end = start;
  while (end < list.length && KEY_RUN.has(list[end].kind)) end++;
  const run = list.slice(start, end);
  const mixed = run.some((c) => c.kind === "set-primary-key") && run.some((c) => c.kind !== "set-primary-key");
  return mixed ? end : start;
}

function mysqlKeyRun(engine: DatabaseEngine, schema: string, state: DesignState, run: readonly DesignChange[]) {
  let current = state;
  const prefix = "ALTER TABLE " + qualified(engine, schema, state.name) + " ";
  const clauses: string[] = [];
  for (const change of run) {
    if (change.kind === "set-primary-key") clauses.push(...mysqlPrimaryKey(engine, current, change.columns));
    else clauses.push(mysqlChange(engine, schema, current, change)[0].slice(prefix.length));
    current = nextState(current, change, engine);
  }
  return { statement: prefix + clauses.join(", "), state: current };
}

function serverStatements(engine: ServerEngine, table: ObjectRef, changes: readonly DesignChange[], current: TableDetails): string[] {
  const schema = table.schema;
  const list = withPrimaryKeyChanges(changes, current);
  let state = initialState(engine, table, current);
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const change = list[i];
    const runEnd = engine === "mysql" || engine === "mariadb" ? mysqlKeyRunEnd(list, i) : i;
    if (runEnd > i) {
      const merged = mysqlKeyRun(engine, schema, state, list.slice(i, runEnd));
      out.push(merged.statement);
      state = merged.state;
      i = runEnd - 1;
      continue;
    }
    out.push(
      ...(engine === "postgresql"
        ? pgChange(schema, state, change, current)
        : engine === "sqlserver"
          ? sqlServerChange(schema, state, change, current)
          : mysqlChange(engine, schema, state, change)),
    );
    state = nextState(state, change, engine);
  }
  return out;
}

export function designStatements(
  engine: DatabaseEngine,
  table: ObjectRef,
  changes: DesignChange[],
  current: TableDetails,
): string[] {
  if (table.kind !== "table") throw new Error("Only tables can be changed in the designer");
  if (engine === "sqlite") return sqliteDesignStatements(table, changes, current);
  return serverStatements(engine, table, changes, current);
}

export function createTableStatement(
  engine: DatabaseEngine,
  schema: string,
  name: string,
  changes: DesignChange[],
): string[] {
  if (!name.trim()) throw new Error("Enter a table name");
  const model = changes.reduce((m, change) => applyChange(m, change, false), emptyModel(name));
  const { create, indexes } = renderModel(engine, schema, model);
  const comments =
    engine === "postgresql" || engine === "sqlserver"
      ? [
          ...(model.comment ? commentStatements(engine, schema, model.name, null, model.comment) : []),
          ...model.columns.flatMap((c) => (c.comment ? commentStatements(engine, schema, model.name, c.name, c.comment) : [])),
        ]
      : [];
  return [create, ...indexes, ...comments];
}

const TYPES: Record<DatabaseEngine, string[]> = {
  postgresql: ["integer", "bigint", "text", "varchar(255)", "boolean", "numeric(12,2)", "timestamptz", "timestamp", "date", "uuid", "jsonb", "smallint", "double precision", "real", "time", "interval", "bytea", "json", "char(1)", "inet", "cidr", "macaddr", "money", "xml", "tsvector", "integer[]", "text[]"],
  sqlserver: ["int", "bigint", "nvarchar(255)", "nvarchar(max)", "bit", "decimal(18,2)", "datetime2", "date", "uniqueidentifier", "varchar(255)", "smallint", "tinyint", "float", "real", "money", "time", "datetimeoffset", "datetime", "nchar(10)", "char(10)", "varchar(max)", "varbinary(max)", "binary(16)", "xml", "rowversion", "geography", "geometry", "hierarchyid", "sql_variant"],
  mysql: ["int", "bigint", "varchar(255)", "text", "tinyint(1)", "decimal(12,2)", "datetime", "timestamp", "date", "json", "char(36)", "smallint", "mediumint", "tinyint", "float", "double", "bit(1)", "time", "year", "mediumtext", "longtext", "tinytext", "blob", "mediumblob", "longblob", "varbinary(255)", "binary(16)", "enum('a','b')", "set('a','b')"],
  mariadb: [],
  sqlite: ["INTEGER", "TEXT", "REAL", "NUMERIC", "BLOB", "BOOLEAN", "DATE", "DATETIME", "VARCHAR(255)", "DECIMAL(12,2)", "JSON"],
};

export function nativeTypes(engine: DatabaseEngine): string[] {
  return engine === "mariadb" ? [...TYPES.mysql, "inet6"] : [...TYPES[engine]];
}
