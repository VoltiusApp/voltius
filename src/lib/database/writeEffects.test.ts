// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import type { DbCopyPlan } from "@/services/database";
import { NO_WRITE_EFFECTS, afterStop, planEffects, writeWarning } from "./writeEffects";

const t = i18n.t.bind(i18n);
const plan = (notes: DbCopyPlan["notes"]): DbCopyPlan =>
  ({ mode: "replace", targetExists: true, create: null, columns: [], skipped: [], notes, refused: null });

describe("write effects", () => {
  it("are read from a copy plan's notes", () => {
    expect(planEffects(null)).toEqual(NO_WRITE_EFFECTS);
    const noted = plan([{ kind: "deleteCascades", tables: ["public.lines"] }, { kind: "notTransactional", engine: "Aria" }]);
    expect(planEffects(noted)).toEqual({ cascades: ["public.lines"], noRollback: "Aria" });
  });

  it("make a Replace's confirmation name the cascade and what a stop leaves", () => {
    const replace = { message: "Every row is deleted first.", table: "public.orders" };
    expect(writeWarning(t, NO_WRITE_EFFECTS, replace)).toBe("Every row is deleted first. If it fails or is cancelled, nothing changes.");
    const effects = { cascades: ["public.lines", "public.notes"], noRollback: "MyISAM" };
    const warned = writeWarning(t, effects, replace);
    expect(warned).toContain("rows that refer to them in public.lines and public.notes (ON DELETE CASCADE)");
    expect(warned).toContain("MyISAM tables don't roll back");
    expect(warned).not.toContain("nothing changes");
    expect(writeWarning(t, NO_WRITE_EFFECTS, null)).toBe("");
    expect(writeWarning(t, effects, null)).toContain("MyISAM tables don't roll back");
  });

  it("keep the unchanged note only for a target that rolls back", () => {
    expect(afterStop(t, NO_WRITE_EFFECTS, "unchanged")).toBe("unchanged");
    expect(afterStop(t, { cascades: [], noRollback: "MEMORY" }, "unchanged")).toContain("MEMORY tables don't roll back");
  });
});
