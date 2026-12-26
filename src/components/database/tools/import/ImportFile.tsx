import { useTranslation } from "react-i18next";
import type { DbCsvDelimiter, DbCsvNull } from "@/services/database";
import { useDatabaseImportStore, type ImportState } from "@/stores/databaseImportStore";
import { FormSelect } from "@/components/shared/FormSelect";
import { Toggle } from "@/components/shared/Toggle";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { ToolOptionRow } from "../shared/ToolFrame";
import { ToolFileRow } from "../shared/ToolFileRow";
import { reasonTitle } from "@/components/shared/greyed";

const DELIMITERS: DbCsvDelimiter[] = ["auto", "comma", "semicolon", "tab", "pipe"];
const NULLS: DbCsvNull[] = ["empty", "backslash_n", "null_word", "none"];

export function ImportFile({ tabId, state, busy }: { tabId: string; state: ImportState; busy: string | undefined }) {
  const { t } = useTranslation();
  const pick = useDatabaseImportStore((s) => s.pick);
  const setFormat = useDatabaseImportStore((s) => s.setFormat);
  const { preview, format } = state;
  const running = busy !== undefined;
  const delimiterName = (d: DbCsvDelimiter) => t(`database.import.delimiters.${d}`);
  const select = (key: string) => ({ className: "w-56 max-w-[60%]", title: t(key), ariaLabel: t(key), disabled: running, tooltip: busy });
  const details = preview && t("database.import.fileDetails", { size: formatSize(preview.size), delimiter: delimiterName(preview.delimiter), encoding: preview.encoding });
  return (
    <>
      <ToolFileRow state={state} details={details} busy={busy} onChoose={() => void pick(tabId)} />
      <ToolOptionRow label={t("database.import.delimiter")}>
        <FormSelect
          {...select("database.import.delimiter")}
          value={format.delimiter}
          options={DELIMITERS.map((d) => ({
            value: d,
            label: d === "auto" && preview ? t("database.import.detected", { delimiter: delimiterName(preview.delimiter) }) : delimiterName(d),
          }))}
          onChange={(v) => void setFormat(tabId, { delimiter: v as DbCsvDelimiter })}
        />
      </ToolOptionRow>
      <ToolOptionRow label={t("database.import.header")}>
        <span {...reasonTitle(busy)}>
          <Toggle checked={format.header} disabled={running} aria-label={t("database.import.header")} onChange={(header) => void setFormat(tabId, { header })} />
        </span>
      </ToolOptionRow>
      <ToolOptionRow label={t("database.import.nullMarker")}>
        <FormSelect
          {...select("database.import.nullMarker")}
          value={format.null}
          options={NULLS.map((n) => ({ value: n, label: t(`database.import.nulls.${n}`) }))}
          onChange={(v) => void setFormat(tabId, { null: v as DbCsvNull })}
        />
      </ToolOptionRow>
    </>
  );
}
