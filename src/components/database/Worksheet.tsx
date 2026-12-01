import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { sql, MSSQL, MySQL, PostgreSQL, SQLite } from "@codemirror/lang-sql";
import type { EditorView } from "@codemirror/view";
import {
  applyEdits,
  query,
  runScript,
  transaction,
  type DatabaseSession,
  type ResultSet,
} from "@/lib/database/client";
import {
  describeTable,
  listObjects,
  pageQuery,
  pageSize,
  tableInfo,
  type BrowseOptions,
  type DatabaseObject,
  type TableInfo,
} from "@/lib/database/catalog";
import { type GridEdit } from "@/lib/database/gridEdits";
import { exportResult, exportTable, saveSqlFile } from "@/lib/database/files";
import { DataGrid } from "./DataGrid";
import { TableFiles } from "./TableFiles";
import { SchemaTools } from "./SchemaTools";

export function Worksheet({
  session,
  close,
}: {
  session: DatabaseSession;
  close: () => void;
}) {
  const [objects, setObjects] = useState<DatabaseObject[]>([]),
    [filter, setFilter] = useState("");
  const [catalogLimited, setCatalogLimited] = useState(false),
    [error, setError] = useState("");
  const [table, setTable] = useState<TableInfo>(),
    [editable, setEditable] = useState(false);
  const [page, setPage] = useState(0),
    [results, setResults] = useState<ResultSet[]>([]);
  const [browse, setBrowse] = useState<BrowseOptions>({}),
    [draft, setDraft] = useState<BrowseOptions>({});
  const [mode, setMode] = useState<"query" | "data" | "structure" | "tools">(
      "query",
    ),
    [text, setText] = useState("");
  const [busy, setBusy] = useState(false),
    [inTransaction, setInTransaction] = useState(false);
  const [message, setMessage] = useState("");
  const running = useRef(false),
    editor = useRef<EditorView | null>(null);
  const file = useRef<HTMLInputElement>(null),
    [resultVersion, setResultVersion] = useState(0);
  const run = useCallback(async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  function show(sets: ResultSet[]) {
    setResults(sets);
    setResultVersion((v) => v + 1);
  }
  const refresh = useCallback(
    async (term: string) => {
      const [set] = await query(session.id, listObjects(session.engine, term));
      setObjects(
        set.rows.map(([schema, name, kind, canEdit]) => ({
          schema: String(schema),
          name: String(name),
          kind: String(kind),
          editable: Number(canEdit) === 1,
        })),
      );
      setCatalogLimited(set.truncated);
    },
    [session],
  );
  useEffect(() => {
    void run(() => refresh(""));
  }, [run, refresh]);
  const extensions = useMemo(
    () => [
      sql({
        dialect: {
          sqlite: SQLite,
          postgresql: PostgreSQL,
          mysql: MySQL,
          mariadb: MySQL,
          sqlserver: MSSQL,
        }[session.engine],
        schema: Object.fromEntries(
          objects.map((o) => [
            o.name,
            o.name === table?.name ? table.columns.map((c) => c.name) : [],
          ]),
        ),
      }),
    ],
    [session.engine, objects, table],
  );
  async function loadPage(info: TableInfo, at: number, opts = browse) {
    const sets = await query(
      session.id,
      pageQuery(session.engine, info, at, opts),
    );
    show(sets);
    setPage(at);
  }
  function openTable(item: DatabaseObject) {
    void run(async () => {
      const [cols] = await query(
        session.id,
        describeTable(session.engine, item),
      );
      if (cols.truncated || !cols.rows.length)
        throw Error("The full column list could not be loaded.");
      const info = tableInfo(item, cols.rows);
      await loadPage(info, 0, {});
      setBrowse({});
      setDraft({});
      setTable(info);
      setEditable(item.editable);
      setMode("data");
    });
  }
  function execute() {
    const view = editor.current,
      sel = view?.state.selection.main;
    const statement =
      view && sel && !sel.empty ? view.state.sliceDoc(sel.from, sel.to) : text;
    if (!statement.trim()) return;
    void run(async () => {
      show(await query(session.id, { sql: statement, parameters: [] }));
      setMode("query");
    });
  }
  function changeTransaction(op: "begin" | "commit" | "rollback") {
    void run(async () => {
      await transaction(session.id, op);
      setInTransaction(op === "begin");
    });
  }
  async function save(edits: GridEdit[]) {
    if (!table || running.current) throw Error("Connection busy");
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await applyEdits(session, table, edits);
      try {
        await loadPage(table, page);
      } catch (e) {
        show([]);
        setError("Saved. Refresh to reload the table. " + String(e));
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="db-worksheet">
      <aside>
        <form
          className="db-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => refresh(filter));
          }}
        >
          <input
            aria-label="Filter tables and views"
            placeholder="Find tables or views"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button disabled={busy}>Find</button>
        </form>
        {catalogLimited && (
          <small>Showing the first 500 objects. Refine the search.</small>
        )}
        <div className="db-objects">
          {objects.map((o) => (
            <button
              key={JSON.stringify([o.schema, o.name])}
              disabled={busy}
              title={o.kind}
              onClick={() => openTable(o)}
            >
              {o.schema}.{o.name}
            </button>
          ))}
        </div>
      </aside>
      <div className="db-main">
        <div className="db-bar">
          <button
            aria-pressed={mode === "query"}
            onClick={() => {
              if (mode !== "query") {
                setMode("query");
                show([]);
              }
            }}
          >
            SQL editor
          </button>
          {table && (
            <>
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await loadPage(table, page);
                    setMode("data");
                  })
                }
              >
                {table.schema}.{table.name}
              </button>
              <button onClick={() => setMode("structure")}>Structure</button>
            </>
          )}
          <button
            disabled={busy}
            aria-pressed={mode === "tools"}
            onClick={() => {
              setMode("tools");
              show([]);
            }}
          >
            Database tools
          </button>
          <button className="db-last" onClick={close}>
            {busy ? "Cancel and disconnect" : "Disconnect"}
          </button>
        </div>
        {mode === "tools" && (
          <SchemaTools
            key={table?.schema + "." + table?.name}
            engine={session.engine}
            table={table}
            busy={busy}
            writable={session.writable}
            inspect={(stmt) =>
              void run(async () => show(await query(session.id, stmt)))
            }
            apply={async (statement) => {
              if (running.current) throw Error("Connection busy");
              running.current = true;
              setBusy(true);
              try {
                show(
                  await query(session.id, { sql: statement, parameters: [] }),
                );
                setMessage("Structure change applied.");
                await refresh(filter);
              } finally {
                running.current = false;
                setBusy(false);
              }
            }}
          />
        )}
        {mode === "query" && (
          <>
            <div
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  execute();
                }
              }}
            >
              <CodeMirror
                value={text}
                height="180px"
                theme="dark"
                extensions={extensions}
                onChange={setText}
                onCreateEditor={(view) => {
                  editor.current = view;
                }}
              />
            </div>
            <div className="db-bar">
              <button
                className="db-primary"
                disabled={busy || !text.trim()}
                onClick={execute}
              >
                Run selection or query
              </button>
              <button disabled={busy} onClick={() => file.current?.click()}>
                Open SQL file…
              </button>
              <input
                hidden
                ref={file}
                type="file"
                accept=".sql,text/plain"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f)
                    void run(async () => {
                      if (f.size > 1024 * 1024)
                        throw Error("SQL file exceeds 1 MiB");
                      setText(await f.text());
                    });
                }}
              />
              <button
                disabled={busy || !text.trim()}
                onClick={() =>
                  void run(async () => {
                    show([]);
                    const count = await runScript(session, text);
                    setMessage(count + " SQL batches completed.");
                    await refresh(filter);
                  })
                }
              >
                Run entire script
              </button>
              <button
                disabled={busy || !text}
                onClick={() => void run(() => saveSqlFile(text))}
              >
                Save SQL file
              </button>
              {!inTransaction ? (
                <button
                  disabled={busy || !session.writable}
                  onClick={() => changeTransaction("begin")}
                >
                  Begin transaction
                </button>
              ) : (
                <>
                  <button
                    disabled={busy}
                    onClick={() => changeTransaction("commit")}
                  >
                    Commit
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => changeTransaction("rollback")}
                  >
                    Rollback
                  </button>
                </>
              )}
            </div>
          </>
        )}
        {mode === "structure" && table ? (
          <div className="db-grid">
            <table>
              <thead>
                <tr>
                  <th>Column</th>
                  <th>Type</th>
                  <th>Primary key</th>
                </tr>
              </thead>
              <tbody>
                {table.columns.map((c, i) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td>{c.type}</td>
                    <td>
                      {table.primaryKey.includes(i)
                        ? table.primaryKey.indexOf(i) + 1
                        : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <>
            {mode === "data" && table && (
              <div className="db-bar">
                <label>
                  Filter{" "}
                  <select
                    value={draft.filterColumn ?? 0}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        filterColumn: Number(e.target.value),
                      })
                    }
                  >
                    {table.columns.map((c, i) => (
                      <option key={i} value={i}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <input
                  aria-label="Contains"
                  value={draft.contains ?? ""}
                  onChange={(e) =>
                    setDraft({ ...draft, contains: e.target.value })
                  }
                  placeholder="Contains…"
                />
                <label>
                  Sort{" "}
                  <select
                    value={draft.sort ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        sort:
                          e.target.value === ""
                            ? undefined
                            : Number(e.target.value),
                      })
                    }
                  >
                    <option value="">Primary key</option>
                    {table.columns.map((c, i) => (
                      <option key={i} value={i}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={!!draft.descending}
                    onChange={(e) =>
                      setDraft({ ...draft, descending: e.target.checked })
                    }
                  />{" "}
                  Descending
                </label>
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const opts = {
                        ...draft,
                        filterColumn: draft.filterColumn ?? 0,
                      };
                      await loadPage(table, 0, opts);
                      setBrowse(opts);
                    })
                  }
                >
                  Apply
                </button>
                <button
                  disabled={busy || page === 0}
                  onClick={() => void run(() => loadPage(table, page - 1))}
                >
                  Previous
                </button>
                <span>Page {page + 1}</span>
                <button
                  disabled={busy || results[0]?.rows.length !== pageSize}
                  onClick={() => void run(() => loadPage(table, page + 1))}
                >
                  Next
                </button>
                <button
                  disabled={busy}
                  onClick={() => void run(() => loadPage(table, page))}
                >
                  Refresh
                </button>
                {(["csv", "ndjson"] as const).map((format) => (
                  <button
                    key={format}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const count = await exportTable(
                          session.id,
                          table.schema,
                          table.name,
                          format,
                        );
                        if (count !== null)
                          setMessage(count + " rows exported.");
                      })
                    }
                  >
                    Export whole table as {format.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
            {results.map((r, i) => (
              <section className="db-result" key={resultVersion + "-" + i}>
                <DataGrid
                  result={r}
                  table={
                    mode === "data" &&
                    editable &&
                    session.writable &&
                    !inTransaction
                      ? table
                      : undefined
                  }
                  disabled={busy}
                  save={save}
                />
                {mode === "data" && table && (
                  <TableFiles
                    table={table}
                    result={r}
                    engine={session.engine}
                    busy={busy}
                    writable={editable && session.writable && !inTransaction}
                    save={save}
                  />
                )}
                {r.columns.length > 0 && (
                  <div className="db-bar">
                    <button
                      onClick={() => void run(() => exportResult(r, "csv"))}
                    >
                      Export shown rows as CSV
                    </button>
                    <button
                      onClick={() => void run(() => exportResult(r, "json"))}
                    >
                      Export JSON
                    </button>
                  </div>
                )}
              </section>
            ))}
          </>
        )}
        {busy && <small role="status">Working…</small>}
        {error && <p role="alert">{error}</p>}
        {message && <small role="status">{message}</small>}
      </div>
    </section>
  );
}
