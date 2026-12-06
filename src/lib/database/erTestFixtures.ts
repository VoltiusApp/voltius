import type { DbColumnDetail, DbConstraintDetail, DbSchemaSnapshot, DbSnapshotObject } from "@/services/database";

export const column = (name: string, over: Partial<DbColumnDetail> = {}): DbColumnDetail => ({
  name, type_name: "integer", nullable: false, default: null, primary_key: false, extra: null, comment: null,
  collation: null, default_expression: null, ...over,
});
export const pk = (name: string) => column(name, { primary_key: true });

export const foreignKey = (
  columns: string[], table: string, targetColumns: string[], schema = "public",
): DbConstraintDetail => ({
  name: `${columns.join("_")}_fkey`,
  kind: "foreign_key",
  columns,
  definition: "",
  references: { schema, table, columns: targetColumns, on_delete: "CASCADE", on_update: null },
});

export const table = (
  name: string, columns: DbColumnDetail[], constraints: DbConstraintDetail[] = [], over: { schema?: string; view?: boolean } = {},
): DbSnapshotObject => ({
  table: { schema: over.schema ?? "public", table: name, qualify: false },
  view: over.view ?? false,
  details: { columns, indexes: [], constraints, comment: null, ddl: "" },
});

export const snapshot = (objects: DbSnapshotObject[], engine: DbSchemaSnapshot["engine"] = "postgres"): DbSchemaSnapshot =>
  ({ engine, schema: objects[0]?.table.schema ?? "public", objects, types: [] });

const body = column("body", { type_name: "text", nullable: true });
const reference = (name: string) => column(name, { nullable: true });

/** customers ← orders ← invoices, notes on its own, and a view. */
export const shopSnapshot = () => snapshot([
  table("customers", [pk("id"), body]),
  table("orders", [pk("id"), reference("customer_id"), body], [foreignKey(["customer_id"], "customers", ["id"])]),
  table("invoices", [pk("id"), reference("order_id"), body], [foreignKey(["order_id"], "orders", ["id"])]),
  table("notes", [pk("id"), body]),
  table("totals", [column("amount")], [], { view: true }),
]);

export const SHOP_TABLES = ["customers", "orders", "invoices", "notes"];
