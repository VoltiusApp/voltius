import { expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { useDatabaseStore, type DbBrowse, type DbQueryTab } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import type { DbCondition, DbRowFilter } from "@/services/database";
import type { TerminalSession } from "@/types";

export const ID = "s1";
export const setTableBrowse = vi.fn(async () => {});
export const setResultsFilter = vi.fn();
const original = useDatabaseStore.getState();

const columns = [
  { name: "id", type_name: "int4" },
  { name: "status", type_name: "text" },
  { name: "total", type_name: "numeric" },
  { name: "blob", type_name: "bytea" },
  { name: "gift", type_name: "bool" },
  { name: "created_at", type_name: "timestamptz" },
];

export const browse = (over: Partial<DbBrowse> = {}): DbBrowse =>
  ({ key: ["id"], more: true, after: null, loadingSince: null, error: null, estimate: null, exact: null, ...over });
export const tableTab = (over: Partial<DbQueryTab> = {}): DbQueryTab => ({
  ...useDatabaseStore.getState().sessions[ID].tabs[0],
  table: { schema: "public", table: "orders" },
  view: "data",
  result: { columns, rows: [], summary: null },
  browse: browse(),
  ...over,
});
export const filterOf = (conditions: DbCondition[], whereText = ""): DbRowFilter => ({ conditions, whereText });
export type ColumnCondition = Extract<DbCondition, { kind: "column" }>;
export const paid: ColumnCondition = { kind: "column", id: "c1", column: "status", op: "eq", values: ["paid"] };
export const connect = (status: TerminalSession["status"]) =>
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "db", status, type: "database" }] });

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const applied = (filter: DbRowFilter) => expect(setTableBrowse).toHaveBeenLastCalledWith(ID, { filter });

export function resetFilterStores() {
  vi.clearAllMocks();
  connect("connected");
  useDatabaseStore.setState({ ...original, sessions: {}, setTableBrowse, setResultsFilter });
  useDatabaseStore.getState().ensure(ID, "postgres");
}
