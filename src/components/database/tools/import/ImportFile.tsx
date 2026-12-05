import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbCsvDelimiter, DbCsvNull } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { readingFile, useDatabaseImportStore, type ImportState } from "@/stores/databaseImportStore";
import { FormSelect } from "@/components/shared/FormSelect";
import { Toggle } from "@/components/shared/Toggle";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { formatSize } from "@/components/filetransfer/SFTPTypes";

const DELIMITERS: DbCsvDelimiter[] = ["auto", "comma", "semicolon", "tab", "pipe"];
const NULLS: DbCsvNull[] = ["empty", "backslash_n", "null_word", "none"];
export const SMALL_BUTTON = "h-7! px-2.5! text-xs!";

function OptionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2 border-t border-t-(--t-border)">
      <span className="flex-1 min-w-0 text-xs text-(--t-text-secondary)">{label}</span>
      {children}
    </div>
  );
}

export function ImportFile({ tabId, state, busy }: { tabId: string; state: ImportState; busy: string | undefined }) {
  const { t } = useTranslation();
  const pick = useDatabaseImportStore((s) => s.pick);
  const setFormat = useDatabaseImportStore((s) => s.setFormat);
  const { file, preview, format, phase, error } = state;
  const running = busy !== undefined;
  const reading = readingFile(phase);
  const delimiterName = (d: DbCsvDelimiter) => t(`database.import.delimiters.${d}`);
  const select = (key: string) => ({ className: "w-56 max-w-[60%]", title: t(key), ariaLabel: t(key), disabled: running, tooltip: busy });
  return (
    <>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <Icon icon="lucide:file-text" width={16} className="shrink-0 text-(--t-text-dim)" />
        <div className="flex-1 min-w-0">
          <span className={`block truncate text-sm ${file ? "text-(--t-text-primary)" : "text-(--t-text-dim)"}`} title={file?.name}>
            {file?.name ?? t("database.import.noFile")}
          </span>
          {reading && <span className="block text-xs text-(--t-text-dim)">{t("database.import.reading")}</span>}
          {!reading && preview && (
            <span className="block truncate text-xs tabular-nums text-(--t-text-dim)">
              {t("database.import.fileDetails", { size: formatSize(preview.size), delimiter: delimiterName(preview.delimiter), encoding: preview.encoding })}
            </span>
          )}
          {phase !== "failed" && error && <span role="alert" className="block text-xs wrap-break-word text-(--t-status-error)">{describeError(error, t)}</span>}
        </div>
        <ToolbarButton
          icon="lucide:folder-open"
          iconSize={14}
          className={SMALL_BUTTON}
          label={t(file ? "database.import.chooseAnother" : "database.import.choose")}
          aria-disabled={running || undefined}
          title={busy}
          onClick={() => { if (!running) void pick(tabId); }}
        />
      </div>
      <OptionRow label={t("database.import.delimiter")}>
        <FormSelect
          {...select("database.import.delimiter")}
          value={format.delimiter}
          options={DELIMITERS.map((d) => ({
            value: d,
            label: d === "auto" && preview ? t("database.import.detected", { delimiter: delimiterName(preview.delimiter) }) : delimiterName(d),
          }))}
          onChange={(v) => void setFormat(tabId, { delimiter: v as DbCsvDelimiter })}
        />
      </OptionRow>
      <OptionRow label={t("database.import.header")}>
        <span title={busy}>
          <Toggle checked={format.header} disabled={running} aria-label={t("database.import.header")} onChange={(header) => void setFormat(tabId, { header })} />
        </span>
      </OptionRow>
      <OptionRow label={t("database.import.nullMarker")}>
        <FormSelect
          {...select("database.import.nullMarker")}
          value={format.null}
          options={NULLS.map((n) => ({ value: n, label: t(`database.import.nulls.${n}`) }))}
          onChange={(v) => void setFormat(tabId, { null: v as DbCsvNull })}
        />
      </OptionRow>
    </>
  );
}
