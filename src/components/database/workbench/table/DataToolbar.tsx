// Toolbar of the data view: refresh, row editing, apply/discard with a SQL
// preview popover, export and import, plus the row range on the right.
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PickerSurface } from "@/components/shared/PickerSurface";
import type { ExportInput } from "@/lib/database/types";
import { ExportMenu } from "../results/ExportMenu";
import { ToolButton, ToolbarDivider } from "../results/ToolButton";
import { TABLE_CHORDS, chordText } from "./tableKeys";
import { ViewToolbar } from "./TableUi";

export interface SqlPreview {
  statements: string[];
  error: string | null;
}

interface Props {
  busy: boolean;
  editable: boolean;
  pending: number;
  applying: boolean;
  onRefresh: () => void;
  onAddRow: () => void;
  onDeleteRows: () => void;
  onApply: () => void;
  onDiscard: () => void;
  preview: () => SqlPreview;
  exportInput: () => ExportInput;
  fileName: string;
  exportTable?: { sessionId: string; schema: string; name: string };
  onImport?: () => void;
  status: ReactNode;
}

export function DataToolbar(props: Props) {
  const { t } = useTranslation();
  const { busy, editable, pending, applying } = props;
  return (
    <ViewToolbar label={t("database.table.data.toolbar")}>
      <ToolButton icon="lucide:refresh-cw" label={t("database.shared.refresh")} shortcut={chordText(TABLE_CHORDS.refresh)} disabled={applying} onClick={props.onRefresh} />
      {editable && (
        <>
          <ToolbarDivider />
          <ToolButton icon="lucide:plus" label={t("database.table.data.addRow")} shortcut={chordText(TABLE_CHORDS.addRow)} disabled={busy} onClick={props.onAddRow} />
          <ToolButton icon="lucide:trash-2" tone="danger" label={t("database.table.data.deleteRows")} shortcut={chordText(TABLE_CHORDS.deleteRows)} disabled={busy} onClick={props.onDeleteRows} />
          <ToolbarDivider />
          <ToolButton
            icon="lucide:check"
            tone={pending ? "accent" : "default"}
            label={t("database.table.data.apply")}
            text={t("database.table.data.applyCount", { count: pending })}
            shortcut={chordText(TABLE_CHORDS.apply)}
            disabled={!pending || busy}
            onClick={props.onApply}
          />
          <PreviewButton preview={props.preview} disabled={!pending} />
          <ToolButton icon="lucide:undo-2" label={t("database.table.data.discard")} disabled={!pending || applying} onClick={props.onDiscard} />
        </>
      )}
      <ToolbarDivider />
      <ExportMenu input={props.exportInput} fileName={props.fileName} table={props.exportTable} disabled={busy} />
      {props.onImport && (
        <ToolButton icon="lucide:file-input" label={t("database.table.data.import")} text={t("database.table.data.importShort")} onClick={props.onImport} />
      )}
      <span className="flex-1" />
      <div className="flex items-center gap-2 text-xs text-(--t-text-dim) tabular-nums whitespace-nowrap">{props.status}</div>
    </ViewToolbar>
  );
}

function PreviewButton({ preview, disabled }: { preview: () => SqlPreview; disabled: boolean }) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState<SqlPreview | null>(null);
  return (
    <>
      <ToolButton
        ref={anchor}
        icon="lucide:file-code-2"
        label={t("database.table.data.previewSql")}
        pressed={shown !== null}
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => setShown(shown ? null : preview())}
      />
      <PickerSurface open={shown !== null} onClose={() => setShown(null)} anchorRef={anchor} width="content" minWidth="24rem" maxHeight={360} glass>
        {shown && (
          <div className="flex flex-col gap-1.5 p-1 max-w-[48rem]">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-(--t-text-dim)">
              {t("database.table.sqlPreview", { count: shown.statements.length })}
            </span>
            {shown.error ? (
              <p role="alert" className="text-xs text-(--t-status-error)">{shown.error}</p>
            ) : (
              <pre aria-label={t("database.table.sqlPreviewLabel")} className="overflow-auto max-h-72 rounded-md bg-(--t-bg-base) border border-(--t-border) p-2 font-mono text-xs leading-relaxed text-(--t-text-primary) whitespace-pre select-text">
                {shown.statements.join("\n")}
              </pre>
            )}
          </div>
        )}
      </PickerSurface>
    </>
  );
}
