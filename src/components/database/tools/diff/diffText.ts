import type { TFunction } from "i18next";
import type { DbDiffNote, DbNoSqlReason, DbSchemaChange } from "@/services/database";
import { DATABASE_ENGINE } from "@/lib/database/engines";

const CHANGE = "database.schemaDiff.change";

export function changeText(t: TFunction, change: DbSchemaChange): string {
  const none = (value: string | null) => value ?? t("database.diff.none");
  switch (change.kind) {
    case "columnAdded":
      return t(`${CHANGE}.columnAdded`, { column: change.column, type: change.typeName });
    case "columnType":
      return t(`${CHANGE}.columnType`, { column: change.column, from: change.from, to: change.to });
    case "columnNullable":
      return t(`${CHANGE}.${change.nullable ? "columnNullable" : "columnNotNull"}`, { column: change.column });
    case "columnDefault":
    case "columnGenerated":
    case "columnCollation":
      return t(`${CHANGE}.${change.kind}`, { column: change.column, from: none(change.from), to: none(change.to) });
    case "constraintAdded":
    case "constraintRemoved": {
      const label = t(`${CHANGE}.${change.kind}`, { constraint: t(`database.schemaDiff.constraint.${change.constraint}`) });
      const detail = [
        change.columns.length ? `(${change.columns.join(", ")})` : "",
        change.references ? `→ ${change.references}` : "",
        change.definition ?? "",
      ].filter(Boolean).join(" ");
      return detail ? `${label}: ${detail}` : label;
    }
    case "rebuilt":
      return t(`${CHANGE}.rebuilt`, { name: change.name, table: change.table });
    case "viewRebuilt":
      return t(`${CHANGE}.viewRebuilt`, { reads: change.reads });
    case "viewDefinition":
      return t(`${CHANGE}.viewDefinition`);
    case "columnRemoved":
      return t(`${CHANGE}.columnRemoved`, { column: change.column });
    default:
      return t(`${CHANGE}.${change.kind}`, { name: change.name });
  }
}

export function noteText(t: TFunction, note: DbDiffNote): string {
  const key = `database.schemaDiff.note.${note.kind}`;
  switch (note.kind) {
    case "dependentViews":
      return t(key, { views: note.views.join(", ") });
    case "sqliteRebuildLoses":
      return t(key, { features: note.features.join(", ") });
    case "referencedFromOtherSchemas":
      return t(key, { tables: note.tables.join(", ") });
    default:
      return t(key, note);
  }
}

export const noSqlText = (t: TFunction, reason: DbNoSqlReason | null) =>
  reason
    ? t(`database.diff.noSql.${reason.kind}`, { source: DATABASE_ENGINE[reason.source].label, target: DATABASE_ENGINE[reason.target].label })
    : null;
