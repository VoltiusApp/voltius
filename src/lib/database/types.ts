// Shared domain types for the database workbench. Pure types only: this file is
// imported by Node's type-stripping test runner, so keep it free of enums,
// namespaces and parameter properties.
import type {
  Cell,
  DatabaseEngine,
  Statement,
} from "./gridEdits.ts";
import type { ResultSet } from "./client.ts";

export type { Cell, DatabaseEngine, Statement, ResultSet };

/** Executes one statement on the session's connection. */
export type Runner = (
  statement: Statement,
  options?: { maxRows?: number },
) => Promise<ResultSet[]>;

/** Everything a metadata helper needs to talk to one open connection. */
export interface MetadataContext {
  engine: DatabaseEngine;
  /** Name of the database the connection is attached to. */
  database: string;
  run: Runner;
}

export type ObjectKind =
  | "table"
  | "view"
  | "materialized-view"
  | "function"
  | "procedure"
  | "trigger"
  | "sequence";

export const objectKinds: readonly ObjectKind[] = [
  "table",
  "view",
  "materialized-view",
  "function",
  "procedure",
  "trigger",
  "sequence",
];

export interface ObjectRef {
  schema: string;
  name: string;
  kind: ObjectKind;
}

export interface DbObject extends ObjectRef {
  /** Rows can be inserted, updated and deleted through the grid. */
  editable: boolean;
  comment?: string;
  /** Estimated row count from the statistics, never an exact COUNT(*). */
  rowEstimate?: number;
  sizeBytes?: number;
  /** For triggers: the table the trigger belongs to. */
  parent?: string;
}

export interface SchemaInfo {
  name: string;
  /** The schema new objects land in (search_path head, dbo, main, current DB). */
  isDefault: boolean;
}

export interface ColumnInfo {
  name: string;
  /** Native type as the server reports it, including length/precision. */
  type: string;
  nullable: boolean;
  defaultValue: string | null;
  comment: string | null;
  collation: string | null;
  /** 1-based position inside the primary key, 0 when not part of it. */
  primaryKeyOrdinal: number;
  /** Identity, computed and generated columns are not writable. */
  writable: boolean;
  autoIncrement: boolean;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  /** Engine specific access method, e.g. btree, CLUSTERED. */
  method?: string;
  definition?: string;
}

export interface ForeignKeyInfo {
  name: string;
  /** Owning table. */
  schema: string;
  table: string;
  columns: string[];
  /** Referenced table. */
  refSchema: string;
  refTable: string;
  refColumns: string[];
  onUpdate?: string;
  onDelete?: string;
}

export interface ConstraintInfo {
  name: string;
  type: "primary" | "unique" | "check" | "foreign" | "exclusion" | "other";
  definition: string;
}

export interface TriggerInfo {
  name: string;
  timing: string;
  events: string;
  definition: string;
}

export interface TableDetails {
  ref: ObjectRef;
  columns: ColumnInfo[];
  /** Column names in key order. */
  primaryKey: string[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  /** Foreign keys in other tables that point at this table. */
  referencedBy: ForeignKeyInfo[];
  constraints: ConstraintInfo[];
  triggers: TriggerInfo[];
  comment: string | null;
  rowEstimate?: number;
  sizeBytes?: number;
}

/** Catalog search hit for the command palette. */
export interface CatalogHit {
  object: DbObject;
  /** Set when the hit matched a column of `object`. */
  column?: string;
}

export interface ProcessInfo {
  id: string;
  user: string;
  database: string;
  client: string;
  state: string;
  /** Seconds the current statement has been running, when known. */
  durationSeconds: number | null;
  query: string;
  /** Lock wait information, when the engine exposes it. */
  waiting: string;
  isCurrentSession: boolean;
}

export interface LockInfo {
  processId: string;
  objectName: string;
  mode: string;
  granted: boolean;
}

export interface PrincipalInfo {
  name: string;
  kind: "user" | "role" | "login";
  canLogin: boolean;
  superuser: boolean;
  memberOf: string[];
}

export interface GrantInfo {
  principal: string;
  privilege: string;
  /** Object the privilege applies to; empty for server/database wide. */
  objectName: string;
  grantable: boolean;
}

export type PrincipalChange =
  | {
      kind: "create";
      name: string;
      password?: string;
      canLogin: boolean;
      role: boolean;
    }
  | { kind: "drop"; name: string }
  | { kind: "password"; name: string; password: string }
  | {
      kind: "grant" | "revoke";
      name: string;
      privileges: string[];
      /** Schema-qualified object, or null for database wide grants. */
      object: { schema: string; name: string } | null;
    }
  | { kind: "add-member" | "remove-member"; name: string; role: string };

/** One edit in the visual table designer. */
export type DesignChange =
  | { kind: "add-column"; column: ColumnDraft }
  | { kind: "drop-column"; column: string }
  | { kind: "rename-column"; column: string; to: string }
  | {
      kind: "alter-column";
      column: string;
      /** Only the fields that changed are set. */
      type?: string;
      nullable?: boolean;
      /** null removes the default. */
      defaultValue?: string | null;
      comment?: string | null;
    }
  | {
      kind: "add-index";
      name: string;
      columns: string[];
      unique: boolean;
    }
  | { kind: "drop-index"; name: string }
  | {
      kind: "add-foreign-key";
      name: string;
      columns: string[];
      refSchema: string;
      refTable: string;
      refColumns: string[];
      onDelete?: string;
      onUpdate?: string;
    }
  | { kind: "drop-foreign-key"; name: string }
  | { kind: "set-primary-key"; columns: string[]; constraintName?: string }
  | { kind: "rename-table"; to: string }
  | { kind: "table-comment"; comment: string | null };

export interface ColumnDraft {
  name: string;
  /** Native type text, e.g. "varchar(255)" or "numeric(12,2)". */
  type: string;
  nullable: boolean;
  defaultValue: string | null;
  primaryKey: boolean;
  autoIncrement: boolean;
  comment: string | null;
}

export type TableAction =
  | { kind: "truncate" }
  | { kind: "drop" }
  | { kind: "rename"; to: string }
  | { kind: "duplicate"; to: string; withData: boolean };

// ---------------------------------------------------------------------------
// Browsing (filters, sorting, paging)

export type FilterOperator =
  | "="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "contains"
  | "not-contains"
  | "starts-with"
  | "ends-with"
  | "like"
  | "in"
  | "not-in"
  | "between"
  | "is-null"
  | "is-not-null";

export interface FilterCondition {
  id: string;
  /** Column index in the table's projection. */
  column: number;
  op: FilterOperator;
  /** Text as typed. For in/not-in: comma separated. */
  value: string;
  /** Upper bound for "between". */
  value2?: string;
  enabled: boolean;
}

export interface SortKey {
  column: number;
  descending: boolean;
}

export interface BrowseOptions {
  offset: number;
  limit: number;
  sort: SortKey[];
  filters: FilterCondition[];
  conjunction: "and" | "or";
  /** Raw SQL condition typed by the user, combined with AND. */
  where?: string;
}

// ---------------------------------------------------------------------------
// SQL text analysis

export interface StatementRange {
  from: number;
  to: number;
  text: string;
}

export type DangerReason =
  | "update-without-where"
  | "delete-without-where"
  | "drop"
  | "truncate"
  | "alter";

export interface SqlAnalysis {
  /** True when every statement only reads (SELECT, SHOW, EXPLAIN, WITH ... SELECT ...). */
  readOnly: boolean;
  dangerous: DangerReason[];
  /** First keyword of each statement, upper-case. */
  kinds: string[];
}

// ---------------------------------------------------------------------------
// Export

export type ExportFormat =
  | "csv"
  | "tsv"
  | "json"
  | "ndjson"
  | "sql"
  | "markdown"
  | "html"
  | "xlsx";

export interface ExportInput {
  columns: string[];
  rows: Cell[][];
  engine: DatabaseEngine;
  /** Target table for SQL INSERT output. */
  table?: { schema: string; name: string };
}

// ---------------------------------------------------------------------------
// Schema comparison

export interface SchemaSnapshot {
  engine: DatabaseEngine;
  schema: string;
  tables: TableDetails[];
  views: { name: string; definition: string }[];
}

export type SchemaDiffEntry =
  | { kind: "table-added" | "table-removed"; table: string }
  | { kind: "column-added" | "column-removed"; table: string; column: ColumnInfo }
  | {
      kind: "column-changed";
      table: string;
      column: string;
      before: ColumnInfo;
      after: ColumnInfo;
    }
  | { kind: "index-added" | "index-removed"; table: string; index: IndexInfo }
  | {
      kind: "foreign-key-added" | "foreign-key-removed";
      table: string;
      foreignKey: ForeignKeyInfo;
    }
  | { kind: "view-added" | "view-removed" | "view-changed"; view: string };

export type RowDiff =
  | { kind: "added" | "removed"; key: string; row: Cell[] }
  | { kind: "changed"; key: string; before: Cell[]; after: Cell[]; columns: number[] };

// ---------------------------------------------------------------------------
// Connections

export type Environment = "" | "production" | "staging" | "development" | "test";

export type TlsMode = "verify-full" | "require" | "disable";
