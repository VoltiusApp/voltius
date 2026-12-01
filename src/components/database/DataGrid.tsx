import { useState } from "react";
import type { GridEdit, Cell } from "@/lib/database/gridEdits";
import type { ResultSet } from "@/lib/database/client";
import { displayCell } from "@/lib/database/files";
import type { TableInfo } from "@/lib/database/catalog";

export function DataGrid({
  result,
  table,
  disabled,
  save,
}: {
  result: ResultSet;
  table?: TableInfo;
  disabled: boolean;
  save: (edits: GridEdit[]) => Promise<void>;
}) {
  const [edit, setEdit] = useState<number | "insert" | null>(null);
  const [changes, setChanges] = useState<Map<number, Cell>>(new Map());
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
            const binary = current instanceof Uint8Array;
            const change = (value: Cell) =>
              setChanges((old) => new Map(old).set(i, value));
            return (
              <label key={col.name}>
                {col.name} <small>{col.type}</small>
                <div className="db-bar">
                  <input
                    disabled={disabled || !col.writable || binary}
                    value={current == null ? "" : displayCell(current)}
                    placeholder={current === null ? "NULL" : "Database default"}
                    onChange={(e) => change(e.target.value)}
                  />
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
                    {displayCell(v)}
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
