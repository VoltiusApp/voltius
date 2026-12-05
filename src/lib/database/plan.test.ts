import { describe, expect, it } from "vitest";
import type { DbEvent, DbValue } from "@/services/database";
import { planReader, planText } from "./plan";

const text = (v: string): DbValue => ({ t: "text", v });
const int = (v: number): DbValue => ({ t: "int", v });
const col = (name: string) => ({ name, type_name: "" });

describe("planText", () => {
  it("prints a one-column plan line by line", () => {
    const set = { columns: [col("QUERY PLAN")], rows: [[text("Seq Scan on t")], [text("  Filter: (id = 1)")]] };
    expect(planText("postgres", [set])).toBe("Seq Scan on t\n  Filter: (id = 1)");
  });

  it("draws SQLite's plan as the tree its shell prints", () => {
    const rows = [
      [int(2), int(0), int(0), text("SCAN t")],
      [int(5), int(0), int(0), text("USE TEMP B-TREE FOR ORDER BY")],
      [int(7), int(5), int(0), text("leaf")],
    ];
    const set = { columns: ["id", "parent", "notused", "detail"].map(col), rows };
    expect(planText("sqlite", [set])).toBe("QUERY PLAN\n|--SCAN t\n`--USE TEMP B-TREE FOR ORDER BY\n   `--leaf");
  });

  it("aligns MySQL's plan table, NULL included", () => {
    const set = { columns: ["id", "table", "key"].map(col), rows: [[int(1), text("orders"), { t: "null" } as DbValue]] };
    expect(planText("mysql", [set])).toBe("id | table  | key\n---+--------+-----\n1  | orders | NULL");
  });
});

describe("planReader", () => {
  it("keeps SQL Server's statement text before its plan, and the time it took", () => {
    const reader = planReader("mssql");
    const events: DbEvent[] = [
      { kind: "begin_result", columns: [col("StmtText")] },
      { kind: "rows", rows: [[text("SELECT * FROM t")]] },
      { kind: "begin_result", columns: [col("StmtText")] },
      { kind: "rows", rows: [[text("  |--Table Scan(OBJECT:([t]))")]] },
      { kind: "done", summary: { rows_affected: null, truncated: false, elapsed_ms: 4 } },
    ];
    events.forEach(reader.onEvent);
    expect(reader.plan()).toEqual({ text: "SELECT * FROM t\n\n  |--Table Scan(OBJECT:([t]))", elapsedMs: 4 });
  });
});
