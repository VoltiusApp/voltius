import { useRef, useState } from "react";
import { invoke } from "@/lib/invoke";
import { saveSystemDialog } from "@/services/systemDialog";
import { importCsv } from "@/lib/database/csv";
import { insertScript } from "@/lib/database/sqlExport";
import type { DatabaseEngine, GridEdit } from "@/lib/database/gridEdits";
import type { ResultSet } from "@/lib/database/client";
import type { TableInfo } from "@/lib/database/catalog";

export function TableFiles({
  table,
  result,
  engine,
  busy,
  writable,
  save,
}: {
  table: TableInfo;
  result: ResultSet;
  engine: DatabaseEngine;
  busy: boolean;
  writable: boolean;
  save: (edits: GridEdit[]) => Promise<void>;
}) {
  const file = useRef<HTMLInputElement>(null),
    [pending, setPending] = useState<GridEdit[]>([]),
    [name, setName] = useState(""),
    [nulls, setNulls] = useState(false),
    [error, setError] = useState("");
  async function read(f: File) {
    try {
      setError("");
      setPending([]);
      if (f.size > 8 * 1024 * 1024) throw Error("CSV file exceeds 8 MiB");
      setPending(importCsv(await f.text(), table, nulls));
      setName(f.name);
    } catch (e) {
      setError(String(e));
    }
  }
  async function exportSql() {
    try {
      const path = await saveSystemDialog({
        defaultPath: "rows.sql",
        filters: [{ name: "SQL", extensions: ["sql"] }],
      });
      if (path)
        await invoke("fs_write_file", {
          path,
          content: insertScript(engine, table, result.rows),
        });
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <div>
      <div className="db-bar">
        <button
          disabled={busy || !result.rows.length}
          onClick={() => void exportSql()}
        >
          Export page as INSERTs
        </button>
        {writable && (
          <>
            <button disabled={busy} onClick={() => file.current?.click()}>
              Import CSV…
            </button>
            <label>
              <input
                type="checkbox"
                checked={nulls}
                disabled={busy || pending.length > 0}
                onChange={(e) => setNulls(e.target.checked)}
              />{" "}
              Unquoted \N means NULL
            </label>
            <input
              hidden
              ref={file}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void read(f);
              }}
            />
          </>
        )}
      </div>
      {pending.length > 0 && (
        <div className="db-bar">
          <span>
            {name} · {pending.length} rows into {table.schema}.{table.name}
          </span>
          <button
            disabled={busy}
            onClick={() =>
              void save(pending)
                .then(() => setPending([]))
                .catch((e) => setError(String(e)))
            }
          >
            Insert all rows
          </button>
          <button disabled={busy} onClick={() => setPending([])}>
            Cancel import
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
