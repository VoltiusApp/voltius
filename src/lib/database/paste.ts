import type { DbColumn } from "@/services/database";
import type { DbQueryTab } from "@/stores/databaseStore";
import { cellRefusal, type EditAction, type EditPlan, type GridRow, type RowKey } from "./editing";

export const MAX_PASTE_CELLS = 50_000;

function parseDelimited(text: string, separator: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let wasQuoted = false;
  const finish = () => {
    record.push(field);
    field = "";
    wasQuoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === separator) finish();
    else if (c === "\r" || c === "\n") {
      finish();
      records.push(record);
      record = [];
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else if (c === '"' && !field && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else field += c;
  }
  if (field || record.length || wasQuoted) {
    finish();
    records.push(record);
  }
  return records;
}

/** Spreadsheet text as rows of cells: tab-separated, CSV when every line has the same width, else one column. */
export function parseClipboardTable(text: string): string[][] {
  const body = text.replace(/\r\n$|\n$|\r$/, "");
  if (!body) return text ? [[""]] : [];
  if (!body.includes("\t") && /[\r\n]/.test(body)) {
    const csv = parseDelimited(body, ",");
    const width = csv[0].length;
    if (width > 1 && csv.every((line) => line.length === width)) return csv;
  }
  return parseDelimited(body, "\t");
}

/** The grid shows every row of the result: none filtered out by a search, none left on the server. */
export const holdsWholeResult = ({ result, browse }: Pick<DbQueryTab, "result" | "browse">, shown: number): boolean =>
  !!result && shown === result.rows.length && (browse ? !browse.more : !result.summary?.truncated);

export interface PasteTarget {
  columns: readonly DbColumn[];
  plan: EditPlan;
  rows: readonly GridRow[];
  anchor: { row: RowKey; col: number };
  selected: ReadonlySet<RowKey>;
  /** The grid holds every row of the result, so lines past the last row become new rows. */
  complete: boolean;
}

export type PastePlan = { action: EditAction | null; pasted: number; skipped: number } | { tooLarge: true };

const cellCount = (lines: readonly string[][]) => lines.reduce((n, line) => n + line.length, 0);

export function planPaste(text: string, target: PasteTarget): PastePlan {
  const { columns, plan, rows, anchor, selected, complete } = target;
  const parsed = parseClipboardTable(text);
  if (cellCount(parsed) > MAX_PASTE_CELLS) return { tooLarge: true };
  const header = parsed.length > 1 && parsed[0].every((name, j) => columns[anchor.col + j]?.name === name);
  const lines = header ? parsed.slice(1) : parsed;
  const fill = lines.length === 1 && lines[0].length === 1 && selected.size > 1;
  const start = rows.findIndex((r) => r.key === anchor.row);
  if (!fill && start < 0) return { action: null, pasted: 0, skipped: cellCount(lines) };
  const placed: { row: GridRow | undefined; line: readonly string[] }[] = fill
    ? rows.filter((r) => selected.has(r.key)).map((row) => ({ row, line: lines[0] }))
    : lines.map((line, i) => ({ row: rows[start + i], line }));

  const actions: EditAction[] = [];
  let pasted = 0;
  let skipped = 0;
  for (const { row, line } of placed) {
    const cells: Record<number, string | null> = {};
    line.forEach((value, j) => {
      const col = anchor.col + j;
      const node = plan.columns[col];
      if (!node || (row ? cellRefusal(true, row, col) : !complete)) {
        skipped++;
        return;
      }
      cells[col] = value === "" && node.nullable ? null : value;
      pasted++;
    });
    if (Object.keys(cells).length === 0) continue;
    actions.push(row ? { type: "set", row: row.key, cells, original: row.original } : { type: "add", cells });
  }
  return { action: actions.length ? { type: "batch", actions } : null, pasted, skipped };
}
