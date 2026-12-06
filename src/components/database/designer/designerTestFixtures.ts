import type { Connection, DatabaseEngine, DatabaseSettings } from "@/types";
import type { DbDesignPlan, DbTableDetails } from "@/services/database";
import { column } from "@/lib/database/erTestFixtures";
import { useDatabaseStore } from "@/stores/databaseStore";
import { useDatabaseDesignStore } from "@/stores/databaseDesignStore";
import { ID, connect } from "../shared/filterTestFixtures";

export const ORDERS = { schema: "public", table: "orders" };

export const orders = (over: Partial<DbTableDetails> = {}): DbTableDetails => ({
  columns: [column("id", { primary_key: true }), column("total", { type_name: "numeric", nullable: true })],
  indexes: [],
  constraints: [],
  comment: null,
  ddl: "CREATE TABLE orders (id integer, total numeric)",
  ...over,
});

export const host = (database: Partial<DatabaseSettings> = {}): Connection =>
  ({ id: "c1", name: "db", host: "db", port: 5432, database: { engine: "postgres", ...database } }) as Connection;

export const planOf = (statements: string[], over: Partial<DbDesignPlan> = {}): DbDesignPlan => ({
  statements, script: statements, renames: [], changes: [], notes: [], alsoChanges: [], transactional: true, rebuild: false, blocked: null,
  ...over,
});

export function editing(engine: DatabaseEngine, details: DbTableDetails = orders()): string {
  connect("connected");
  useDatabaseDesignStore.setState({ designs: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, engine);
  const tab = useDatabaseStore.getState().sessions[ID].tabs[0];
  useDatabaseStore.setState((s) => ({
    sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], tabs: [{ ...tab, table: ORDERS, view: "structure" as const, details }] } },
  }));
  useDatabaseDesignStore.getState().edit(ID, tab.id);
  return tab.id;
}
