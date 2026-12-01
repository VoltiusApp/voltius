import {
  identifier,
  type DatabaseEngine,
  type Statement,
} from "./gridEdits.ts";

export type ColumnType =
  | "integer"
  | "bigint"
  | "text"
  | "short text"
  | "decimal"
  | "date"
  | "timestamp"
  | "binary"
  | "boolean";
export const columnTypes: ColumnType[] = [
  "integer",
  "bigint",
  "short text",
  "text",
  "decimal",
  "date",
  "timestamp",
  "binary",
  "boolean",
];
export interface ColumnDefinition {
  name: string;
  type: ColumnType;
  required: boolean;
  primary: boolean;
}
export type SchemaChange =
  | { kind: "table"; columns: ColumnDefinition[] }
  | { kind: "column"; column: ColumnDefinition }
  | { kind: "index"; index: string; columns: string[]; unique: boolean }
  | { kind: "view"; view: string; columns: string[] }
  | { kind: "drop table" | "drop view" };

export function schemaStatement(
  engine: DatabaseEngine,
  schema: string,
  table: string,
  change: SchemaChange,
): string {
  const q = (s: string) => identifier(engine, s.trim());
  const target = q(schema) + "." + q(table);
  const mysql = engine === "mariadb" || engine === "mysql";
  function definition(c: ColumnDefinition) {
    const types: Record<ColumnType, string> = {
      integer: "INTEGER",
      bigint: "BIGINT",
      "short text": engine === "sqlserver" ? "NVARCHAR(255)" : "VARCHAR(255)",
      text: engine === "sqlserver" ? "NVARCHAR(MAX)" : "TEXT",
      decimal: "DECIMAL(18,4)",
      date: "DATE",
      timestamp:
        engine === "sqlserver" ? "DATETIME2" : mysql ? "DATETIME" : "TIMESTAMP",
      binary:
        engine === "sqlserver"
          ? "VARBINARY(MAX)"
          : engine === "postgresql"
            ? "BYTEA"
            : "BLOB",
      boolean: engine === "sqlserver" ? "BIT" : "BOOLEAN",
    };
    if (!types[c.type]) throw Error("Unknown column type");
    return (
      q(c.name) +
      " " +
      types[c.type] +
      (c.required || c.primary ? " NOT NULL" : "")
    );
  }
  function names(input: string[]) {
    if (
      !input.length ||
      new Set(input.map((c) => c.trim().toLowerCase())).size !== input.length
    )
      throw Error("Choose distinct columns");
    return input.map(q).join(", ");
  }
  switch (change.kind) {
    case "table": {
      names(change.columns.map((c) => c.name));
      const fields = change.columns.map(definition),
        keys = change.columns.filter((c) => c.primary);
      if (keys.length)
        fields.push("PRIMARY KEY (" + names(keys.map((k) => k.name)) + ")");
      return (
        "CREATE TABLE " + target + " (\n  " + fields.join(",\n  ") + "\n);"
      );
    }
    case "column":
      return (
        "ALTER TABLE " + target + " ADD " + definition(change.column) + ";"
      );
    case "index": {
      const index =
        (engine === "sqlite" ? q(schema) + "." : "") + q(change.index);
      return (
        "CREATE " +
        (change.unique ? "UNIQUE " : "") +
        "INDEX " +
        index +
        " ON " +
        (engine === "sqlite" ? q(table) : target) +
        " (" +
        names(change.columns) +
        ");"
      );
    }
    case "view":
      return (
        "CREATE VIEW " +
        q(schema) +
        "." +
        q(change.view) +
        " AS SELECT " +
        names(change.columns) +
        " FROM " +
        target +
        ";"
      );
    case "drop table":
      return "DROP TABLE " + target + ";";
    case "drop view":
      return "DROP VIEW " + target + ";";
  }
}

export const catalogSections = [
  "Indexes",
  "Foreign keys",
  "Views",
  "Triggers",
  "Routines",
  "Sessions",
  "Roles",
] as const;
export type CatalogSection = (typeof catalogSections)[number];
export function catalogReport(
  engine: DatabaseEngine,
  section: CatalogSection,
): Statement | undefined {
  const mysql = engine === "mysql" || engine === "mariadb";
  const queries: Record<CatalogSection, string | undefined> =
    engine === "sqlite"
      ? {
          Indexes:
            "SELECT tbl_name AS table_name,name,sql FROM main.sqlite_schema WHERE type='index' ORDER BY 1,2",
          "Foreign keys":
            "SELECT s.name AS table_name,f.* FROM main.sqlite_schema s JOIN pragma_foreign_key_list(s.name) f WHERE s.type='table' ORDER BY s.name,f.id,f.seq",
          Views:
            "SELECT name,sql FROM main.sqlite_schema WHERE type='view' ORDER BY name",
          Triggers:
            "SELECT tbl_name,name,sql FROM main.sqlite_schema WHERE type='trigger' ORDER BY 1,2",
          Routines: undefined,
          Sessions: undefined,
          Roles: undefined,
        }
      : engine === "postgresql"
        ? {
            Indexes:
              "SELECT schemaname,tablename,indexname,indexdef FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1,2,3",
            "Foreign keys":
              "SELECT n.nspname AS schema,t.relname AS table_name,c.conname AS name,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE c.contype='f' ORDER BY 1,2,3",
            Views:
              "SELECT schemaname,viewname,definition FROM pg_views WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1,2",
            Triggers:
              "SELECT event_object_schema,event_object_table,trigger_name,event_manipulation,action_statement FROM information_schema.triggers ORDER BY 1,2,3",
            Routines:
              "SELECT routine_schema,routine_name,routine_type,routine_definition FROM information_schema.routines WHERE routine_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1,2",
            Sessions:
              "SELECT pid,datname,usename,state,wait_event_type,wait_event FROM pg_stat_activity ORDER BY pid",
            Roles:
              "SELECT rolname,rolcanlogin,rolcreatedb,rolcreaterole FROM pg_roles ORDER BY rolname",
          }
        : mysql
          ? {
              Indexes:
                "SELECT table_name,index_name,seq_in_index,column_name,non_unique FROM information_schema.statistics WHERE table_schema=DATABASE() ORDER BY 1,2,3",
              "Foreign keys":
                "SELECT table_name,constraint_name,column_name,referenced_table_name,referenced_column_name FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND referenced_table_name IS NOT NULL ORDER BY 1,2,ordinal_position",
              Views:
                "SELECT table_name,view_definition FROM information_schema.views WHERE table_schema=DATABASE() ORDER BY 1",
              Triggers:
                "SELECT event_object_table,trigger_name,event_manipulation,action_statement FROM information_schema.triggers WHERE trigger_schema=DATABASE() ORDER BY 1,2",
              Routines:
                "SELECT routine_name,routine_type,routine_definition FROM information_schema.routines WHERE routine_schema=DATABASE() ORDER BY 1",
              Sessions:
                "SELECT id,user,db,command,time,state FROM information_schema.processlist ORDER BY id",
              Roles: "SHOW GRANTS",
            }
          : {
              Indexes:
                "SELECT s.name AS [schema],t.name AS [table],i.name AS [index],c.name AS [column],ic.key_ordinal,i.is_unique FROM sys.indexes i JOIN sys.tables t ON i.object_id=t.object_id JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.index_columns ic ON i.object_id=ic.object_id AND i.index_id=ic.index_id JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id ORDER BY 1,2,3,ic.index_column_id",
              "Foreign keys":
                "SELECT OBJECT_SCHEMA_NAME(f.parent_object_id) AS [schema],OBJECT_NAME(f.parent_object_id) AS [table],f.name,COL_NAME(k.parent_object_id,k.parent_column_id) AS [column],OBJECT_NAME(k.referenced_object_id) AS referenced_table,COL_NAME(k.referenced_object_id,k.referenced_column_id) AS referenced_column FROM sys.foreign_keys f JOIN sys.foreign_key_columns k ON k.constraint_object_id=f.object_id ORDER BY 1,2,3",
              Views:
                "SELECT SCHEMA_NAME(schema_id) AS [schema],name,OBJECT_DEFINITION(object_id) AS definition FROM sys.views WHERE is_ms_shipped=0 ORDER BY 1,2",
              Triggers:
                "SELECT OBJECT_NAME(parent_id) AS parent_name,name,OBJECT_DEFINITION(object_id) AS definition FROM sys.triggers WHERE is_ms_shipped=0 ORDER BY 1,2",
              Routines:
                "SELECT SCHEMA_NAME(schema_id) AS [schema],name,type_desc,OBJECT_DEFINITION(object_id) AS definition FROM sys.objects WHERE type IN ('P','FN','IF','TF') AND is_ms_shipped=0 ORDER BY 1,2",
              Sessions:
                "SELECT session_id,login_name,status,DB_NAME(database_id) AS database_name FROM sys.dm_exec_sessions WHERE is_user_process=1 ORDER BY session_id",
              Roles:
                "SELECT name,type_desc FROM sys.database_principals WHERE type='R' ORDER BY name",
            };
  const sql = queries[section];
  return sql ? { sql, parameters: [] } : undefined;
}
