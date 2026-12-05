import { z } from "zod";
import type { Tool } from "../types";
import type { ToolSurfacePorts } from "../coreTools";
import { refusal } from "../refusal";
import {
  DATABASE_EXPORT_MAX_ROWS, DATABASE_QUERY_DEFAULT_ROWS, DATABASE_QUERY_MAX_ROWS, type PluginDatabaseExportSource,
} from "@/plugins/domains/databases";
import { RESULT_EXPORT_FORMATS, type ResultExportFormat } from "@/lib/database/export";
import { DRAFT_MODES, type DraftMode } from "@/lib/database/draft";
import type { RequestedChange } from "@/lib/database/editing";
import { isDatabaseProtocol } from "@/utils/connectionType";
import { closeSessionOp, makeGate, openSessionOp, sessionAuditMeta, sessionGate } from "./helpers";

export const DATABASE_PERMISSIONS = [
  "database:read", "database:query", "sessions:read", "sessions:write", "connections:read", "audit",
] as const;

const NOT_A_DATABASE = () => refusal("not an open database tab; call database_list_sessions for the current ids");
const NOT_A_DATABASE_HOST = () => refusal('not a database host; use the "id" of a list_connections entry that has `database`');

const CELL = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const DATABASE_FIELD = { database: z.string().min(1).optional() };
const DATABASE_NOTE =
  " `database` picks another database on the same server (names from database_list_databases); "
  + "omitted, it is the host's own database, not the active query tab's.";

const failure = (err: unknown, extra?: Record<string, unknown>) =>
  refusal(err instanceof Error ? err.message : String(err), extra);

/** The text of the verbs that act on a database, ending in the consumer's own approval sentence. */
export function databaseDescriptions(approval: string) {
  return {
    database_open:
      "Open a saved database host as a tab and wait for it to connect. `connectionId` is the "
      + "\"id\" of a list_connections entry that has `database`. Returns the tab (its `sessionId`, "
      + `engine, database, environment and read-only flag) once connected, or the connection error. ${approval}`,
    database_close:
      `Close a database tab you opened with database_open. A tab the user opened is refused. ${approval}`,
    database_cancel:
      "Cancel a database_query or database_export of yours still running in a database tab. A query "
      + "or export the user started is refused. "
      + `\`cancelled: false\` means nothing was running. ${approval}`,
    database_query:
      "Run one SQL statement on an open database tab and return its columns and rows. It runs as "
      + "the active query tab's run, so the tab shows it running and the user can cancel it; it is "
      + "refused while the connection is busy. It always runs read-only, even on a connection that "
      + "allows writes: statements that would change data and known side-effecting functions are "
      + "refused, and the statement runs in a transaction that is rolled back. These checks are a "
      + "safety net; the database account's privileges are the real guarantee. Send a single statement. "
      + `\`limit\` caps the rows returned (default ${DATABASE_QUERY_DEFAULT_ROWS}, `
      + `at most ${DATABASE_QUERY_MAX_ROWS}); \`truncated\` says when more rows were left out. The `
      + `statement lands in the host's query history, marked as run by you.${DATABASE_NOTE} ${approval}`,
    database_export:
      "Export rows from an open database tab and return them as text: csv, tsv, json, ndjson, sql "
      + "(INSERT statements) or markdown. Nothing is written to disk. Give either `table` "
      + "({ schema, name, limit }) or `sql` (one statement), never both. It runs like database_query: "
      + "as the active query tab's run, read-only, rolled back, with known side-effecting functions refused; the "
      + "database account's privileges are the real guarantee. "
      + `At most ${DATABASE_EXPORT_MAX_ROWS} rows; \`truncated\` says when more `
      + "were left out, and `binaryPreviews` when binary values were cut to their first bytes."
      + `${DATABASE_NOTE} A \`table\` is read from that database. ${approval}`,
    database_stage_changes:
      "Stage row changes in a database tab's results grid, exactly as if the user had edited the "
      + "grid, and bring the tab to the front. Nothing is written: the user reviews the staged rows "
      + "and presses Apply. `changes` is a list of { kind: insert | update | delete, key, values }: "
      + "`key` ({ column: value }) picks one loaded row by its values as shown, and is required for "
      + "update and delete; `values` ({ column: value or null }) sets cells, and is required for "
      + "update. Generated columns can't be set. Editing is refused, with the grid's reason, on a "
      + "read-only connection, when the result lacks the table's primary key, when its table or "
      + "schema can't be resolved, or when it shows a table column twice. Returns what was staged "
      + "and the SQL that Apply would run.",
  };
}

export function buildDatabaseTools(ports: ToolSurfacePorts): Tool[] {
  const gate = makeGate(ports);
  const descriptions = databaseDescriptions("Prompts the user.");
  const isDatabase = (sessionId: string) => ports.api.databases.list().some((d) => d.sessionId === sessionId);
  const onDatabase = (sessionId: string) => (isDatabase(sessionId) ? null : NOT_A_DATABASE());

  const command = async (
    tool: string,
    raw: Record<string, unknown>,
    run: (sessionId: string, args: Record<string, unknown>) => Promise<unknown>,
    recorded?: (args: Record<string, unknown>) => string,
  ) => {
    const sg = await sessionGate(ports, gate, tool, raw, () => onDatabase(String(raw.sessionId)));
    if (!sg.ok) return sg.result;
    const on = sg.g.args.database ? `-- database: ${String(sg.g.args.database)}\n` : "";
    const local = recorded && { command: on + recorded(sg.g.args) };
    ports.audit(sg.g.scope, "agent.command_run", sessionAuditMeta(ports, sg, tool), local);
    return run(sg.sessionId, sg.g.args).catch(failure);
  };

  return [
    {
      name: "database_list_sessions",
      description:
        "List the database tabs open right now: each tab's `sessionId`, host name, engine, database, "
        + "environment (development, staging, production), whether its connection is read-only, and "
        + "its query tabs (`tabs`: id, name, whether it is the active one, running, and whether it "
        + "holds staged edits; `tool` marks a tool's tab, such as a CSV import, which these tools never "
        + "use). Use a `sessionId` with database_list_databases, database_schema, "
        + "database_query, database_export, database_draft_query and database_stage_changes; those "
        + "act on the active query tab, or on the first query tab when a tool's tab is active.",
      risk: "auto",
      schema: z.object({}),
      execute: async () => Promise.all(ports.api.databases.list().map(async (d) => ({
        ...d,
        tabs: await ports.api.databases.tabs(d.sessionId).catch(() => []),
      }))),
    },
    {
      name: "database_open",
      description: descriptions.database_open,
      risk: "prompt",
      schema: z.object({ connectionId: z.string() }),
      execute: async (raw) => {
        const opened = await openSessionOp(ports, gate, "database_open", raw, async (id) => {
          const conn = await ports.api.connections.get(id);
          return conn && isDatabaseProtocol(conn) ? null : NOT_A_DATABASE_HOST();
        });
        if (!opened.ok) return opened.result;
        const { sessionId } = opened;
        return ports.api.databases.whenConnected(sessionId).catch((err) => failure(err, { sessionId }));
      },
    },
    {
      name: "database_close",
      description: descriptions.database_close,
      risk: "prompt",
      schema: z.object({ sessionId: z.string() }),
      execute: async (raw) => closeSessionOp(ports, gate, "database_close", raw, onDatabase),
    },
    {
      name: "database_schema",
      description:
        "Read the schema of an open database tab: its schemas, their tables and views (each "
        + "column's type, nullability and primary key), and their routines, triggers and sequences. `sessionId` is an id from database_list_sessions."
        + DATABASE_NOTE,
      risk: "auto",
      schema: z.object({ sessionId: z.string(), ...DATABASE_FIELD }),
      execute: async (raw) => {
        const sessionId = String(raw.sessionId);
        return onDatabase(sessionId) ?? ports.api.databases.schema(sessionId, raw.database as string | undefined).catch(failure);
      },
    },
    {
      name: "database_list_databases",
      description:
        "List the databases the host shows on an open database tab's server: `default` is the host's "
        + "own database, `databases` the names you can pass as `database`, and `complete` is false "
        + "when the login may not list every database on the server. `sessionId` is an id from "
        + "database_list_sessions.",
      risk: "auto",
      schema: z.object({ sessionId: z.string() }),
      execute: async (raw) => {
        const sessionId = String(raw.sessionId);
        return onDatabase(sessionId)
          ?? ports.api.databases.databases(sessionId).then(({ names, ...rest }) => ({ ...rest, databases: names }), failure);
      },
    },
    {
      name: "database_draft_query",
      description:
        "Put SQL in a database tab's editor without running it, and bring the tab to the front so the "
        + "user can review and run it. `mode` is replace (the default), insert at the cursor, or "
        + "append, in the active query tab; `newTab: true` opens a new query tab holding just the SQL "
        + "instead. `tabName` names the query tab drafted into. The change is one undo step in the "
        + "editor. Returns the query tab's `tabId` and `tabName`, and `placed`: \"now\" when the text "
        + "is in the editor, or \"on_open\" when that tab's editor was not showing: the text goes in "
        + "when it next opens. Works on read-only and production tabs: nothing reaches the database, "
        + "and running it stays with the user. With `database`, it always opens a new query tab on "
        + "that database, even when `newTab` is false, because the active tab may be on another one; "
        + "omitted, it drafts into the active query tab (or a new one with `newTab`) as before.",
      risk: "auto",
      schema: z.object({
        sessionId: z.string(),
        sql: z.string().trim().min(1),
        mode: z.enum(DRAFT_MODES).optional(),
        newTab: z.boolean().optional(),
        tabName: z.string().trim().min(1).max(80).optional(),
        ...DATABASE_FIELD,
      }),
      execute: async (raw) => {
        const sessionId = String(raw.sessionId);
        const mode = (raw.mode as DraftMode | undefined) ?? "replace";
        const options = { newTab: raw.newTab === true, ...(raw.tabName ? { tabName: String(raw.tabName) } : {}), ...(raw.database ? { database: String(raw.database) } : {}) };
        return onDatabase(sessionId)
          ?? ports.api.databases.draft(sessionId, String(raw.sql), mode, options)
            .then(({ placed, ...tab }) => ({ drafted: true, mode, ...tab, placed: placed ? "now" : "on_open" }), failure);
      },
    },
    {
      name: "database_stage_changes",
      description: descriptions.database_stage_changes,
      risk: "auto",
      schema: z.object({
        sessionId: z.string(),
        changes: z.array(z.object({
          kind: z.enum(["insert", "update", "delete"]),
          key: z.record(z.string(), CELL).optional(),
          values: z.record(z.string(), CELL).optional(),
        })).min(1),
      }),
      execute: async (raw) => {
        const sessionId = String(raw.sessionId);
        return onDatabase(sessionId)
          ?? ports.api.databases.stageChanges(sessionId, raw.changes as RequestedChange[]).catch(failure);
      },
    },
    {
      name: "database_query",
      description: descriptions.database_query,
      risk: "prompt",
      schema: z.object({
        sessionId: z.string(),
        sql: z.string().trim().min(1),
        limit: z.number().int().min(1).max(DATABASE_QUERY_MAX_ROWS).optional(),
        ...DATABASE_FIELD,
      }),
      execute: async (raw) =>
        command("database_query", raw, (sessionId, args) => {
          const limit = args.limit === undefined ? undefined : Number(args.limit);
          return ports.api.databases.query(sessionId, String(args.sql), limit, args.database as string | undefined);
        }, (args) => String(args.sql)),
    },
    {
      name: "database_export",
      description: descriptions.database_export,
      risk: "prompt",
      schema: z.object({
        sessionId: z.string(),
        table: z.object({
          schema: z.string(),
          name: z.string().min(1),
          limit: z.number().int().min(1).max(DATABASE_EXPORT_MAX_ROWS).optional(),
        }).optional(),
        sql: z.string().trim().min(1).optional(),
        format: z.enum(RESULT_EXPORT_FORMATS),
        ...DATABASE_FIELD,
      }).refine((a) => (a.table === undefined) !== (a.sql === undefined), { message: "give either `table` or `sql`" }),
      execute: async (raw) =>
        command("database_export", raw, (sessionId, args) => {
          const source = (args.table ? { table: args.table } : { sql: String(args.sql) }) as PluginDatabaseExportSource;
          return ports.api.databases.export(sessionId, source, args.format as ResultExportFormat, args.database as string | undefined);
        }, (args) => (args.sql === undefined ? JSON.stringify(args.table) : String(args.sql))),
    },
    {
      name: "database_cancel",
      description: descriptions.database_cancel,
      risk: "prompt",
      schema: z.object({ sessionId: z.string() }),
      execute: async (raw) =>
        command("database_cancel", raw, async (sessionId) => ({ cancelled: await ports.api.databases.cancel(sessionId) })),
    },
  ];
}
