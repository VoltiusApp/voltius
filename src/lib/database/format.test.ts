import { describe, expect, it } from "vitest";
import { sqlFormatter } from "./format";

describe("sqlFormatter", () => {
  it("formats in each engine's dialect, keeping its quoted names", async () => {
    const [postgres, mssql, mysql] = await Promise.all((["postgres", "mssql", "mysql"] as const).map(sqlFormatter));
    expect(postgres("select a, b from t where x = 1")).toBe("SELECT\n  a,\n  b\nFROM\n  t\nWHERE\n  x = 1");
    expect(mssql("select [a b] from [t]")).toBe("SELECT\n  [a b]\nFROM\n  [t]");
    expect(mysql("select `a` from `t`")).toBe("SELECT\n  `a`\nFROM\n  `t`");
  });
});
