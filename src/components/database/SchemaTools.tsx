import { useState } from "react";
import type { TableInfo } from "@/lib/database/catalog";
import type { DatabaseEngine, Statement } from "@/lib/database/gridEdits";
import {
  catalogReport,
  catalogSections,
  columnTypes,
  schemaStatement,
  type ColumnDefinition,
  type SchemaChange,
  type ColumnType,
} from "@/lib/database/schema";

const blank = (): ColumnDefinition => ({
  name: "",
  type: "short text",
  required: false,
  primary: false,
});

export function SchemaTools({
  engine,
  table,
  writable,
  busy,
  inspect,
  apply,
}: {
  engine: DatabaseEngine;
  table?: TableInfo;
  writable: boolean;
  busy: boolean;
  inspect: (statement: Statement) => void;
  apply: (statement: string) => Promise<void>;
}) {
  const [kind, setKind] = useState<SchemaChange["kind"]>("table");
  const [schema, setSchema] = useState(
    table?.schema ??
      {
        sqlite: "main",
        sqlserver: "dbo",
        postgresql: "public",
        mysql: "",
        mariadb: "",
      }[engine],
  );
  const [name, setName] = useState(table?.name ?? ""),
    [object, setObject] = useState("");
  const [columns, setColumns] = useState<ColumnDefinition[]>([blank()]),
    [selected, setSelected] = useState<string[]>([]),
    [unique, setUnique] = useState(false);
  const [preview, setPreview] = useState(""),
    [error, setError] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  function resetPreview() {
    setPreview("");
    setConfirmed(false);
    setError("");
  }
  function build() {
    resetPreview();
    try {
      const change: SchemaChange =
        kind === "table"
          ? { kind, columns }
          : kind === "column"
            ? { kind, column: columns[0] }
            : kind === "index"
              ? { kind, index: object, columns: selected, unique }
              : kind === "view"
                ? { kind, view: object, columns: selected }
                : { kind };
      setPreview(schemaStatement(engine, schema, name, change));
    } catch (e) {
      setError(String(e));
    }
  }
  function field(i: number, patch: Partial<ColumnDefinition>) {
    setColumns((list) =>
      list.map((c, n) => (i === n ? { ...c, ...patch } : c)),
    );
  }
  const dropping = kind === "drop table" || kind === "drop view";
  return (
    <section aria-label="Database tools">
      <div className="db-bar">
        {catalogSections.map((section) => {
          const stmt = catalogReport(engine, section);
          return (
            stmt && (
              <button
                key={section}
                disabled={busy}
                onClick={() => inspect(stmt)}
              >
                {section === "Roles" &&
                (engine === "mysql" || engine === "mariadb")
                  ? "My grants"
                  : section}
              </button>
            )
          );
        })}
      </div>
      {writable && (
        <details className="db-connect">
          <summary>Change structure</summary>
          <fieldset disabled={busy} onChange={resetPreview}>
            <label>
              Operation
              <select
                value={kind}
                onChange={(e) =>
                  setKind(e.target.value as SchemaChange["kind"])
                }
              >
                {(
                  [
                    ["table", "Create table"],
                    ["column", "Add column"],
                    ["index", "Create index"],
                    ["view", "Create view"],
                    ["drop table", "Drop table"],
                    ["drop view", "Drop view"],
                  ] as const
                ).map(([v, n]) => (
                  <option key={v} value={v}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Schema or database
              <input
                value={schema}
                onChange={(e) => setSchema(e.target.value)}
              />
            </label>
            <label>
              {kind === "drop view" ? "View" : "Table"}
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {(kind === "table" || kind === "column") &&
              (kind === "column" ? columns.slice(0, 1) : columns).map(
                (c, i) => (
                  <div className="db-bar" key={i}>
                    <label>
                      Column name
                      <input
                        value={c.name}
                        onChange={(e) => field(i, { name: e.target.value })}
                      />
                    </label>
                    <label>
                      Type
                      <select
                        value={c.type}
                        onChange={(e) =>
                          field(i, { type: e.target.value as ColumnType })
                        }
                      >
                        {columnTypes.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={c.required}
                        onChange={(e) =>
                          field(i, { required: e.target.checked })
                        }
                      />
                      Required
                    </label>
                    {kind === "table" && (
                      <>
                        <label>
                          <input
                            type="checkbox"
                            checked={c.primary}
                            onChange={(e) =>
                              field(i, { primary: e.target.checked })
                            }
                          />
                          Primary key
                        </label>
                        {columns.length > 1 && (
                          <button
                            onClick={() => {
                              resetPreview();
                              setColumns((v) => v.filter((_, n) => n !== i));
                            }}
                          >
                            Remove column
                          </button>
                        )}
                      </>
                    )}
                  </div>
                ),
              )}
            {kind === "table" && (
              <button
                onClick={() => {
                  resetPreview();
                  setColumns((v) => [...v, blank()]);
                }}
              >
                Add another column
              </button>
            )}
            {(kind === "index" || kind === "view") && (
              <>
                <label>
                  {kind === "index" ? "Index name" : "New view name"}
                  <input
                    value={object}
                    onChange={(e) => setObject(e.target.value)}
                  />
                </label>
                <label>
                  Columns (one name per line)
                  <textarea
                    value={selected.join("\n")}
                    onChange={(e) => setSelected(e.target.value.split("\n"))}
                  />
                </label>
                {kind === "index" && (
                  <label>
                    <input
                      type="checkbox"
                      checked={unique}
                      onChange={(e) => setUnique(e.target.checked)}
                    />
                    Unique index
                  </label>
                )}
              </>
            )}
            <button onClick={build}>Preview SQL</button>
          </fieldset>
          {preview && (
            <>
              <pre>{preview}</pre>
              {dropping && (
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  Confirm removal of {schema}.{name}
                </label>
              )}
              <button
                disabled={busy || (dropping && !confirmed)}
                onClick={() => {
                  void apply(preview)
                    .then(resetPreview)
                    .catch((e) => setError(String(e)));
                }}
              >
                Apply reviewed SQL
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </details>
      )}
    </section>
  );
}
