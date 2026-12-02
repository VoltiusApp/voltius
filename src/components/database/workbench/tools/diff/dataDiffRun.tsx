// Data diff execution (read both sides ordered by key) and the result columns.
import type { TFunction } from "i18next";
import { browseStatement } from "@/lib/database/browse";
import type { TableInfo } from "@/lib/database/catalog";
import { displayCell } from "@/lib/database/files";
import type { Cell, ResultSet, RowDiff, TableDetails } from "@/lib/database/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { Badge } from "../controls";
import type { ToolColumn } from "../ToolTable";
import { trackedRead } from "../toolActions";
import type { TaskProgress } from "../useToolTask";
import { compareRows } from "./diffModel";

/** Upper bound of rows read per side (the backend's result limit). */
export const MAX_DIFF_ROWS = 10_000;

export interface RowComparison {
  diffs: RowDiff[];
  /** Compared column names (present on both sides). */
  columns: string[];
  /** Key column indexes into `columns`. */
  keys: number[];
  target: { schema: string; name: string };
  targetId: string;
  sourceRows: number;
  targetRows: number;
  truncated: boolean;
  limit: number;
}

interface Side {
  session: WorkbenchSession;
  details: TableDetails;
}

function projection(details: TableDetails, columns: string[], keys: number[]): TableInfo {
  return {
    schema: details.ref.schema,
    name: details.ref.name,
    columns: columns.map((name) => ({
      name,
      type: details.columns.find((c) => c.name === name)?.type ?? "",
      writable: false,
    })),
    primaryKey: keys,
  };
}

async function readSide(side: Side, columns: string[], keys: number[], limit: number, label: string): Promise<ResultSet> {
  const statement = browseStatement(side.session.engine, projection(side.details, columns, keys), {
    offset: 0,
    limit,
    sort: keys.map((column) => ({ column, descending: false })),
    filters: [],
    conjunction: "and",
  });
  const results = await trackedRead(side.session, label, (ctx) => ctx.run(statement, { maxRows: limit }));
  return results[0] ?? { columns: [], rows: [], affected: null, truncated: false };
}

export async function fetchComparedRows(
  source: Side,
  target: Side,
  columns: string[],
  keys: number[],
  limit: number,
  report: (progress: TaskProgress) => void,
  t: TFunction,
): Promise<RowComparison> {
  const label = t("database.tools.diff.dataTitle");
  report({ value: null, label: t("database.tools.diff.readingRows") });
  const [left, right] = await Promise.all([
    readSide(source, columns, keys, limit, label),
    readSide(target, columns, keys, limit, label),
  ]);
  report({ value: 1, label: t("database.tools.diff.comparing") });
  return {
    diffs: compareRows(keys, left.rows, right.rows),
    columns,
    keys,
    target: { schema: target.details.ref.schema, name: target.details.ref.name },
    targetId: target.session.id,
    sourceRows: left.rows.length,
    targetRows: right.rows.length,
    truncated: left.truncated || right.truncated || left.rows.length >= limit || right.rows.length >= limit,
    limit,
  };
}

const KIND_TONE = { added: "ok", removed: "error", changed: "warning" } as const;

function cellView(value: Cell) {
  return value === null ? <span className="text-(--t-text-muted) italic">NULL</span> : displayCell(value);
}

export function diffColumns(outcome: RowComparison, t: TFunction): ToolColumn<RowDiff>[] {
  const kind: ToolColumn<RowDiff> = {
    key: "kind",
    label: t("database.tools.diff.kind"),
    width: "8.5rem",
    render: (d) => <Badge tone={KIND_TONE[d.kind]}>{t(`database.tools.diff.rowKind.${d.kind}`)}</Badge>,
  };
  const valueColumns = outcome.columns.map<ToolColumn<RowDiff>>((name, index) => ({
    key: "c" + index,
    label: name,
    width: "10rem",
    title: (d) => {
      if (d.kind !== "changed") return displayCell(d.row[index]);
      return `${displayCell(d.before[index])} → ${displayCell(d.after[index])}`;
    },
    render: (d) => {
      if (d.kind !== "changed") return cellView(d.row[index]);
      if (!d.columns.includes(index)) return <span className="text-(--t-text-dim)">{cellView(d.after[index])}</span>;
      return (
        <span>
          <span className="line-through text-(--t-text-dim)">{cellView(d.before[index])}</span>
          {" → "}
          <span className="font-medium text-(--t-status-warning)">{cellView(d.after[index])}</span>
        </span>
      );
    },
  }));
  return [kind, ...valueColumns];
}
