import type { TFunction } from "i18next";
import { formatNumber } from "@/utils/localeFormat";

export const compactCount = (n: number): string => formatNumber(n, { notation: "compact" });

export const approxRows = (rows: number | null, t: TFunction): string | null =>
  rows === null ? null : t("database.table.approx", { n: compactCount(rows) });

export const estimatedRows = (rows: number, t: TFunction): string =>
  t("database.table.rows.estimate", { count: rows, n: compactCount(rows) });
