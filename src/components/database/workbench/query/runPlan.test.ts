// Runs the planning helpers against the real SQL text library.
import { describe, expect, it } from "vitest";
import { needsConfirmation, planRun, prepareStatements, rangesForRun } from "./runPlan";

const doc = "SELECT 1;\n\nDELETE FROM orders;\nUPDATE t SET a = :value WHERE id = :id;";

describe("rangesForRun with the real splitter", () => {
  it("runs the statement under the cursor", () => {
    const at = doc.indexOf("DELETE") + 3;
    const [range] = rangesForRun("postgresql", doc, { from: at, to: at }, "statement");
    expect(range.text.trim().startsWith("DELETE FROM orders")).toBe(true);
    expect(doc.slice(range.from, (range.from ?? 0) + range.text.length)).toBe(range.text);
  });

  it("splits the whole document for scripts and keeps offsets", () => {
    const ranges = rangesForRun("postgresql", doc, { from: 0, to: 0 }, "script");
    expect(ranges).toHaveLength(3);
    for (const range of ranges) expect(doc.slice(range.from, (range.from ?? 0) + range.text.length)).toBe(range.text);
  });

  it("offsets ranges inside a selection", () => {
    const from = doc.indexOf("DELETE");
    const ranges = rangesForRun("postgresql", doc, { from, to: doc.length }, "statement");
    expect(ranges).toHaveLength(2);
    expect(ranges[0].from).toBe(from);
  });
});

describe("planRun with the real analyzer", () => {
  it("flags dangerous writes and parameters", () => {
    const ranges = rangesForRun("postgresql", doc, { from: 0, to: 0 }, "script");
    const plan = planRun("postgresql", ranges);
    expect(plan.readOnly[0]).toBe(true);
    expect(plan.writes).toBe(true);
    expect(plan.dangerous).toContain("delete-without-where");
    expect(plan.parameters).toEqual(["value", "id"]);
    expect(needsConfirmation(plan, "")).toBe(true);
    const prepared = prepareStatements(plan, { value: { value: "x", type: "text" }, id: { value: "3", type: "auto" } });
    expect(prepared[2].statement.parameters).toEqual(["x", 3n]);
    expect(prepared[2].statement.sql).toContain("SET a = ? WHERE id = ?");
  });

  it("does not confirm plain reads, even on production", () => {
    const plan = planRun("postgresql", [{ text: "SELECT * FROM orders" }]);
    expect(needsConfirmation(plan, "production")).toBe(false);
  });
});
