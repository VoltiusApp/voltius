// Engine-specific catalog access for PostgreSQL, SQL Server, MySQL, MariaDB and
// SQLite. Every function receives a MetadataContext and runs its own statements,
// so callers never see engine differences.
//
// CONTRACT: the signatures re-exported here are shared by the workbench UI.
// Change them only together with every caller. Implementations live in
// ./metadata/*.ts:
//
//   supportedKinds(engine): ObjectKind[]                      lists.ts
//   listDatabases(ctx): Promise<string[]>                     lists.ts  (SQLite: ["main"])
//   listSchemas(ctx): Promise<SchemaInfo[]>                   lists.ts  (MySQL/MariaDB: the current database)
//   listObjects(ctx, schema, kind, search?): Promise<DbObject[]>
//                                                             lists.ts  (sorted by name, ≤ 5000, stats where cheap)
//   allColumns(ctx, limit = 2000): Promise<Record<"schema.table", string[]>>
//                                                             lists.ts
//   searchCatalog(ctx, term, limit = 50): Promise<CatalogHit[]>
//                                                             lists.ts  (objects first, then columns)
//   describeColumns(ctx, ref): Promise<ColumnInfo[]>          columns.ts
//   describeTable(ctx, ref): Promise<TableDetails>            describe.ts
//   objectDdl(ctx, ref): Promise<string>                      ddl.ts
//   listProcesses(ctx) / listLocks(ctx)                       server.ts (SQLite: [])
//   killProcessStatement(engine, id, mode): Statement         server.ts
//   listPrincipals(ctx) / listGrants(ctx, principal)          principals.ts (SQLite: [])
//   privilegeNames(engine) / principalStatements(engine, change)
//                                                             principals.ts
//   nativeTypes(engine)                                       design.ts
//   designStatements(engine, table, changes, current)         design.ts + sqliteDesign.ts
//   createTableStatement(engine, schema, name, changes)       design.ts
//   tableActionStatements(engine, ref, action)                templates.ts
//   sqlTemplate(engine, ref, columns, kind)                   templates.ts
//   qualifiedName(engine, ref)                                templates.ts
//
// Conventions: generated/computed columns report "GENERATED ALWAYS AS (expr)
// STORED|VIRTUAL" as ColumnInfo.defaultValue. Grants on a whole schema use the
// object name "schema.*" in GrantInfo and `{ schema, name: "" }` (or "*") in
// PrincipalChange; `object: null` means the current database.
export {
  allColumns,
  listDatabases,
  listObjects,
  listSchemas,
  searchCatalog,
  supportedKinds,
} from "./metadata/lists.ts";
export { describeColumns } from "./metadata/columns.ts";
export { describeTable } from "./metadata/describe.ts";
export { objectDdl } from "./metadata/ddl.ts";
export {
  killProcessStatement,
  listLocks,
  listProcesses,
} from "./metadata/server.ts";
export {
  listGrants,
  listPrincipals,
  principalStatements,
  privilegeNames,
} from "./metadata/principals.ts";
export {
  createTableStatement,
  designStatements,
  nativeTypes,
} from "./metadata/design.ts";
export {
  qualifiedName,
  sqlTemplate,
  tableActionStatements,
} from "./metadata/templates.ts";
