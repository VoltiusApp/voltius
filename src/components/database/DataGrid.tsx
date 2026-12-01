import { useState } from "react";
import type { GridEdit, Cell } from "@/lib/database/gridEdits";
import type { ResultSet } from "@/lib/database/client";
import { displayCell } from "@/lib/database/files";
import type { TableInfo } from "@/lib/database/catalog";

function gridValue(value: Cell) {
  if (value instanceof Uint8Array)
    return (
      value.byteLength +
      " bytes · " +
      displayCell(value.subarray(0, 32)) +
      (value.byteLength > 32 ? "…" : "")
    );
  return displayCell(value);
}

export function DataGrid({
  result,
  table,
  disabled: busy,
  save,
}: {
  result: ResultSet;
  table?: TableInfo;
  disabled: boolean;
  save: (edits: GridEdit[]) => Promise<void>;
}) {
  const [edit, setEdit] = useState<number | "insert" | null>(null);
  const [changes, setChanges] = useState<Map<number, Cell>>(new Map());
  const [reading, setReading] = useState(false);
  const disabled = busy || reading;
  const [confirmDelete, setConfirmDelete] = useState(false),
    [error, setError] = useState("");
  function start(index: number | "insert") {
    setEdit(index);
    setChanges(new Map());
    setConfirmDelete(false);
    setError("");
  }
  async function submit(remove: boolean) {
    if (edit === null) return;
    const change: GridEdit =
      edit === "insert"
        ? { kind: "insert", values: changes }
        : remove
          ? { kind: "delete", original: result.rows[edit] }
          : { kind: "update", original: result.rows[edit], values: changes };
    try {
      await save([change]);
      setEdit(null);
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <>
      {table && (
        <div className="db-bar">
          <button disabled={disabled} onClick={() => start("insert")}>
            Insert row
          </button>
          {table.primaryKey.length === 0 && (
            <small>
              A primary key is required to update or delete existing rows.
            </small>
          )}
        </div>
      )}
      {edit !== null && table && (
        <section className="db-row-editor" aria-label="Row editor">
          <strong>{edit === "insert" ? "Insert row" : "Edit row"}</strong>
          {table.columns.map((col, i) => {
            const original =
              edit === "insert" ? undefined : result.rows[edit][i];
            const current = changes.has(i) ? changes.get(i) : original;
            const binary =
              current instanceof Uint8Array ||
              /^(?:(?:tiny|medium|long)?blob|(?:var)?binary|bytea|image)(?:\b|\()/i.test(
                col.type,
              );
            const change = (value: Cell) =>
              setChanges((old) => new Map(old).set(i, value));
            return (
              <label key={col.name}>
                {col.name} <small>{col.type}</small>
                <div className="db-bar">
                  <input
                    disabled={disabled || !col.writable || binary}
                    value={current == null ? "" : gridValue(current)}
                    placeholder={current === null ? "NULL" : "Database default"}
                    onChange={(e) => change(e.target.value)}
                  />
                  {binary && col.writable && (
                    <input
                      aria-label={"Choose binary file for " + col.name}
                      type="file"
                      disabled={disabled}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (!f) return;
                        setReading(true);
                        setError("");
                        try {
                          if (f.size > 2 * 1024 * 1024)
                            throw Error(
                              "Choose a binary file of at most 2 MiB",
                            );
                          change(new Uint8Array(await f.arrayBuffer()));
                        } catch (err) {
                          setError(String(err));
                        } finally {
                          setReading(false);
                        }
                      }}
                    />
                  )}
                  {col.writable && (
                    <button disabled={disabled} onClick={() => change(null)}>
                      NULL
                    </button>
                  )}
                </div>
              </label>
            );
          })}
          <div className="db-bar">
            <button
              className="db-primary"
              disabled={disabled || (edit !== "insert" && !changes.size)}
              onClick={() => void submit(false)}
            >
              Save row
            </button>
            {edit !== "insert" && (
              <button
                disabled={disabled}
                onClick={() =>
                  confirmDelete ? void submit(true) : setConfirmDelete(true)
                }
              >
                {confirmDelete ? "Confirm deletion" : "Delete row…"}
              </button>
            )}
            <button disabled={disabled} onClick={() => setEdit(null)}>
              Cancel
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </section>
      )}
      <div className="db-grid">
        <table>
          <thead>
            <tr>
              {table && <th />}
              {result.columns.map((name, i) => (
                <th key={i}>{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, r) => (
              <tr key={r}>
                {table && (
                  <td>
                    <button
                      disabled={disabled || !table.primaryKey.length}
                      onClick={() => start(r)}
                    >
                      Edit
                    </button>
                  </td>
                )}
                {row.map((v, i) => (
                  <td key={i} className={v === null ? "db-null" : undefined}>
                    {gridValue(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        {result.affected === null
          ? result.rows.length + " rows"
          : result.affected + " affected"}
        {result.truncated && " · Display limit reached"}
      </small>
    </>
  );
}
