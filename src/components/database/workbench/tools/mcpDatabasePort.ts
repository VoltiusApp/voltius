// App side of the database MCP verbs (src/plugins/toolSurface/tools/database.ts):
// open sessions from the workbench store, cached catalog metadata and queued,
// guarded statement execution.
import i18n from "@/i18n";
import { query, type ResultSet } from "@/lib/database/client";
import { displayCell } from "@/lib/database/files";
import { analyzeSql, splitStatements } from "@/lib/database/sqlText";
import type { Cell, DatabaseEngine, DbObject, TableDetails } from "@/lib/database/types";
import type { DatabasePort, DatabaseQueryResult, DatabaseSessionInfo } from "@/plugins/toolSurface/tools/database";
import { fetchAllColumns, fetchObjects, fetchSchemas, fetchTableDetails } from "@/stores/databaseCatalogStore";
import { findSession, useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { afterExecute, beforeExecute, track } from "../sessionActions";

/** Objects listed by database_schema before the list is cut. */
export const MAX_SCHEMA_OBJECTS = 500;

function info(s: WorkbenchSession): DatabaseSessionInfo {
  return {
    id: s.id,
    name: s.name,
    engine: s.engine,
    database: s.database,
    serverVersion: s.serverVersion,
    readOnly: !s.writable,
    environment: s.environment,
    transaction: { mode: s.transaction.mode, open: s.transaction.open },
  };
}

/** Longest cell text handed to the model; longer values are cut with "…". */
export const MAX_CELL_CHARS = 4096;
/** Cell text of one call across all result sets; later rows are dropped. */
export const MAX_RESPONSE_CHARS = 1_000_000;

export function cellText(value: Cell): string | null {
  if (value === null) return null;
  return value instanceof Uint8Array ? "0x" + displayCell(value) : displayCell(value);
}

/**
 * Text rows for the model, bounded so a wide result cannot flood its context:
 * cells over MAX_CELL_CHARS are cut, and rows stop once the call's budget is
 * spent. `clipped` reports either.
 */
export function toQueryResults(results: readonly ResultSet[], budget = MAX_RESPONSE_CHARS): DatabaseQueryResult[] {
  let remaining = budget;
  return results.map((result) => {
    let clipped = false;
    const rows: (string | null)[][] = [];
    for (const row of result.rows) {
      if (remaining <= 0) {
        clipped = true;
        break;
      }
      rows.push(
        row.map((value) => {
          const text = cellText(value);
          if (text === null) return null;
          const cut = text.length > MAX_CELL_CHARS ? text.slice(0, MAX_CELL_CHARS) + "…" : text;
          if (cut !== text) clipped = true;
          remaining -= cut.length;
          return cut;
        }),
      );
    }
    return { columns: result.columns, rows, truncated: result.truncated, clipped, affected: result.affected };
  });
}

function session(id: string): WorkbenchSession {
  const found = findSession(id);
  if (!found) throw new Error(i18n.t("database.shared.sessionClosed"));
  return found;
}

export function describeTableForModel(details: TableDetails) {
  return {
    schema: details.ref.schema,
    name: details.ref.name,
    kind: details.ref.kind,
    comment: details.comment,
    rowEstimate: details.rowEstimate ?? null,
    columns: details.columns.map((c) => ({
      name: c.name,
      type: c.type,
      nullable: c.nullable,
      default: c.defaultValue,
      primaryKey: c.primaryKeyOrdinal > 0,
      autoIncrement: c.autoIncrement,
      comment: c.comment,
    })),
    primaryKey: details.primaryKey,
    indexes: details.indexes.map((i) => ({ name: i.name, columns: i.columns, unique: i.unique, primary: i.primary })),
    foreignKeys: details.foreignKeys.map((fk) => ({
      name: fk.name,
      columns: fk.columns,
      references: { schema: fk.refSchema, table: fk.refTable, columns: fk.refColumns },
    })),
    referencedBy: details.referencedBy.map((fk) => ({ schema: fk.schema, table: fk.table, columns: fk.columns })),
  };
}

async function describeSchema(s: WorkbenchSession, requested: string | undefined, table: string | undefined) {
  const schemas = await fetchSchemas(s);
  const schema = requested ?? (schemas.find((x) => x.isDefault) ?? schemas[0])?.name;
  if (schema === undefined) return { schemas: [], objects: [] };
  if (requested !== undefined && !schemas.some((x) => x.name === requested))
    throw new Error(`no schema named ${requested}; schemas: ${schemas.map((x) => x.name).join(", ")}`);
  const [tables, views] = await Promise.all([fetchObjects(s, schema, "table"), fetchObjects(s, schema, "view")]);
  const objects: DbObject[] = [...tables, ...views];
  if (table !== undefined) {
    const match = objects.find((o) => o.name === table) ?? objects.find((o) => o.name.toLowerCase() === table.toLowerCase());
    if (!match) throw new Error(`no table or view named ${table} in schema ${schema}`);
    return { table: describeTableForModel(await fetchTableDetails(s, match)) };
  }
  const columns = await fetchAllColumns(s);
  return {
    schemas: schemas.map((x) => x.name),
    schema,
    objects: objects.slice(0, MAX_SCHEMA_OBJECTS).map((o) => ({
      name: o.name,
      kind: o.kind,
      rowEstimate: o.rowEstimate ?? null,
      columns: columns[`${o.schema}.${o.name}`] ?? null,
    })),
    truncated: objects.length > MAX_SCHEMA_OBJECTS,
  };
}

export const workbenchDatabasePort: DatabasePort = {
  sessions: () => useDatabaseWorkbench.getState().sessions.map(info),

  check(engine, sql) {
    const typed = engine as DatabaseEngine;
    const analysis = analyzeSql(typed, sql);
    return {
      statements: splitStatements(typed, sql).filter((s) => s.text.trim()).length,
      readOnly: analysis.readOnly,
      dangerous: analysis.dangerous,
    };
  },

  schema: (sessionId, options) => describeSchema(session(sessionId), options.schema, options.table),

  async query(sessionId, sql, maxRows) {
    const s = session(sessionId);
    const results = await track(
      s,
      i18n.t("database.tools.mcp.queryLabel"),
      async () => {
        await beforeExecute(s.id, sql);
        const sets = await query(s.id, { sql, parameters: [] }, { maxRows });
        afterExecute(s.id, sql);
        return sets;
      },
      (sets) => sets[0]?.affected ?? sets[0]?.rows.length ?? null,
    );
    return toQueryResults(results);
  },
};
