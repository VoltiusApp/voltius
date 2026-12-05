import type { DbSchemaNode } from "@/services/database";
import type { DbSchemaState } from "@/stores/databaseStore";

export const schemaNode = (over: Partial<DbSchemaNode> = {}): DbSchemaNode =>
  ({ name: "public", tables: [], routines: [], triggers: [], sequences: [], ...over });

export const loadedSchemas = (schemas: DbSchemaNode[]): Record<string, DbSchemaState> =>
  ({ "": { tree: { schemas }, loading: false, error: null } });
