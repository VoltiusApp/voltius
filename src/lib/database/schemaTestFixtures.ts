import type { DbSchemaNode, DbSchemaTree, DbTableNode } from "@/services/database";
import type { DbSchemaState, DbSessionState } from "@/stores/databaseStore";

export const schemaNode = (over: Partial<DbSchemaNode> = {}): DbSchemaNode =>
  ({ name: "public", tables: [], routines: [], triggers: [], sequences: [], ...over });

export const tableNode = (name: string, over: Partial<DbTableNode> = {}): DbTableNode =>
  ({ name, kind: "table", columns: [], rows: null, ...over });

export const loaded = (tree: DbSchemaTree): DbSchemaState => ({ tree, loading: false, error: null });

export const loadedSchemas = (schemas: DbSchemaNode[]): Record<string, DbSchemaState> => ({ "": loaded({ schemas }) });

export const dbSession = (over: Partial<DbSessionState> = {}): DbSessionState => ({
  engine: "postgres",
  hostId: "c1",
  schemas: {},
  objectNames: {},
  nameSearch: [],
  tableDetails: {},
  databases: { default: "shop", names: ["shop", "billing", "crm"], complete: true },
  databasesError: null,
  tableExport: null,
  tabs: [],
  activeTabId: "",
  manualCommit: false,
  transactions: {},
  ending: null,
  ...over,
});
