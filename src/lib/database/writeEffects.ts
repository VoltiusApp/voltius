import type { TFunction } from "i18next";
import type { DbCopyPlan, DbWriteEffects } from "@/services/database";
import { formatList } from "@/utils/localeFormat";

export const NO_WRITE_EFFECTS: DbWriteEffects = Object.freeze({ cascades: [], noRollback: null }) as DbWriteEffects;

/** The effects a copy's plan names in its notes. */
export function planEffects(plan: DbCopyPlan | null): DbWriteEffects {
  const notes = plan?.notes ?? [];
  return {
    cascades: notes.flatMap((n) => (n.kind === "deleteCascades" ? n.tables : [])),
    noRollback: notes.flatMap((n) => (n.kind === "notTransactional" ? [n.engine] : []))[0] ?? null,
  };
}

/** What a stopped write leaves: `unchanged` unless the target keeps what was written. */
export const afterStop = (t: TFunction, effects: DbWriteEffects, unchanged: string) =>
  effects.noRollback ? t("database.tools.writes.noRollback", { engine: effects.noRollback }) : unchanged;

/** A confirmation's warning: a Replace's deletes and where they cascade, then what a stop leaves. */
export function writeWarning(t: TFunction, effects: DbWriteEffects, replace: { message: string; table: string } | null): string {
  if (!replace) return afterStop(t, effects, "");
  const cascades = effects.cascades.length > 0 && t("database.tools.writes.cascades", { table: replace.table, tables: formatList(effects.cascades) });
  return [replace.message, cascades, afterStop(t, effects, t("database.tools.writes.rollsBack"))].filter(Boolean).join(" ");
}
