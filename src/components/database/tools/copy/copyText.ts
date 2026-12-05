import type { TFunction } from "i18next";
import type { DbCopyNote, DbCopyRefusal } from "@/services/database";
import { backendErrorCode, backendErrorParams } from "@/services/backendErrors";
import { formatList } from "@/utils/localeFormat";

const param = (t: TFunction, key: string, value: unknown) => {
  if (Array.isArray(value)) return formatList(value.map(String));
  return key === "constraint" ? t(`database.schemaDiff.constraint.${String(value)}`) : value;
};

export function copyText(t: TFunction, group: "note" | "refused", item: DbCopyNote | DbCopyRefusal): string {
  const { kind, ...params } = item;
  const values = Object.fromEntries(Object.entries(params).map(([key, value]) => [key, param(t, key, value)]));
  const bare = item.kind === "constraintNotCopied" && item.columns.length === 0;
  return t(`database.copy.${group}.${bare ? "constraintNotCopiedBare" : kind}`, values);
}

/** The refusal a copy met when its plan was made again as it ran. */
export function refusalOf(e: unknown): DbCopyRefusal | null {
  const refusal = backendErrorCode(e) === "db-copy-refused" ? backendErrorParams(e)?.refusal : undefined;
  if (!refusal) return null;
  try {
    return JSON.parse(refusal) as DbCopyRefusal;
  } catch {
    return null;
  }
}
