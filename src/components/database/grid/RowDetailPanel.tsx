// Side panel showing the focused row as a form (Ctrl+Shift+D). Fields commit
// on Enter/blur through the same pending-changes path as the grid.
import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/lib/database/gridEdits";
import { BinaryActions } from "./BinaryActions";
import { BooleanChoices, isolateKey } from "./CellEditor";
import { booleanCell, booleanOf, editorText, isNumericKind, parseInput, type ValueKind } from "./cellValues";
import { DEFAULT_VALUE, type PendingValue, type RowStatus } from "./pendingChanges";
import type { Notify } from "./useGridActions";
import type { GridColumn } from "./types";

export interface RowDetailPanelProps {
  columns: readonly GridColumn[];
  kinds: readonly ValueKind[];
  engine: DatabaseEngine;
  /** Display row, or null when nothing is focused. */
  row: number | null;
  title: string;
  status: RowStatus;
  value: (column: number) => PendingValue;
  changed: (column: number) => boolean;
  editBlock: (column: number) => string | null;
  onChange: (column: number, value: PendingValue) => void;
  onNavigateForeignKey?: (column: number, value: PendingValue) => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onClose: () => void;
  notify: Notify;
}

const ICON_BUTTON =
  "w-6 h-6 grid place-items-center rounded-md text-(--t-text-dim) hover:bg-(--t-bg-card-hover) hover:text-(--t-text-primary) disabled:opacity-30 disabled:pointer-events-none";
const FIELD =
  "w-full min-w-0 rounded-md px-2 text-[13px] bg-(--t-bg-input) border text-(--t-text-primary) outline-none form-input disabled:opacity-60";

interface FieldProps {
  column: GridColumn;
  kind: ValueKind;
  engine: DatabaseEngine;
  value: PendingValue;
  changed: boolean;
  block: string | null;
  onChange: (value: PendingValue) => void;
  onNavigate?: () => void;
  notify: Notify;
}

function BooleanField({ value, engine, nullable, disabled, onChange }: {
  value: PendingValue;
  engine: DatabaseEngine;
  nullable: boolean;
  disabled: boolean;
  onChange: (value: PendingValue) => void;
}) {
  return (
    <div role="group" className="flex gap-1">
      <BooleanChoices
        value={value === DEFAULT_VALUE ? undefined : booleanOf(value)}
        nullable={nullable}
        disabled={disabled}
        size="field"
        onPick={(next) => onChange(next === null ? null : booleanCell(next, engine, value))}
      />
    </div>
  );
}

function TextField({ column, kind, engine, value, block, onChange }: FieldProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = draft ?? editorText(value, kind);
  const multiline = kind === "json" || kind === "longtext" || shown.includes("\n");
  const placeholder = value === DEFAULT_VALUE ? t("database.grid.default") : value === null ? t("database.grid.null") : undefined;
  const commit = () => {
    if (draft === null) return;
    // Text equal to what was shown is no edit (JSON is shown re-indented).
    if (draft === editorText(value, kind)) {
      setDraft(null);
      setError(null);
      return;
    }
    const result = parseInput(draft, kind, engine, value, column.nullable !== false);
    if (!result.ok) return setError(t("database.grid.editor.invalid." + result.error));
    setDraft(null);
    setError(null);
    onChange(result.value);
  };
  const common = {
    value: shown,
    placeholder,
    disabled: block !== null,
    title: block ?? undefined,
    spellCheck: false,
    "aria-label": column.name,
    "aria-invalid": error !== null,
    onBlur: commit,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setDraft(e.target.value);
      setError(null);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      isolateKey(e);
      if (e.key === "Escape") {
        setDraft(null);
        setError(null);
      } else if (e.key === "Enter" && (!multiline || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        commit();
      }
    },
  };
  const border = error ? "border-(--t-status-error)" : "border-(--t-border)";
  return (
    <>
      {multiline ? (
        <textarea {...common} rows={Math.min(8, Math.max(3, shown.split("\n").length))} className={`${FIELD} ${border} py-1.5 resize-y ${kind === "json" ? "font-mono text-[12px]" : ""}`} />
      ) : (
        <input {...common} className={`${FIELD} ${border} h-7 ${isNumericKind(kind) ? "tabular-nums" : ""} placeholder:italic placeholder:text-(--t-text-dim)`} />
      )}
      {error && <span role="alert" className="text-[11px] text-(--t-status-error)">{error}</span>}
    </>
  );
}

function DetailField(props: FieldProps) {
  const { column, kind, engine, value, changed, block, onChange, onNavigate, notify } = props;
  const { t } = useTranslation();
  const pk = column.primaryKeyOrdinal ?? 0;
  const binary = kind === "binary" || value instanceof Uint8Array;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5 min-w-0">
        {pk > 0 && <Icon icon="lucide:key-round" width={11} className="shrink-0 text-(--t-status-warning)" />}
        {column.foreignKey && <Icon icon="lucide:link-2" width={11} className="shrink-0 text-(--t-accent)" />}
        <span className="text-xs font-semibold truncate text-(--t-text-primary)" title={column.comment ?? column.name}>{column.name}</span>
        {changed && <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-(--t-accent)" aria-label={t("database.grid.rowStatus.updated")} />}
        <span className="ml-auto text-[10.5px] font-mono truncate text-(--t-text-dim)">{column.type}</span>
      </div>
      <div className="flex items-start gap-1">
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          {kind === "boolean" ? (
            <BooleanField value={value} engine={engine} nullable={column.nullable !== false} disabled={block !== null} onChange={onChange} />
          ) : binary ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-(--t-text-secondary)">
                {value instanceof Uint8Array ? t("database.grid.editor.binary.size", { count: value.length }) : value === DEFAULT_VALUE ? t("database.grid.default") : t("database.grid.null")}
              </span>
              <BinaryActions bytes={value instanceof Uint8Array ? value : null} fileName={column.name + ".bin"} canLoad={block === null} onLoad={onChange} notify={notify} />
            </div>
          ) : (
            <TextField {...props} />
          )}
        </div>
        {block === null && column.nullable !== false && value !== null && (
          <button type="button" className={ICON_BUTTON} title={t("database.grid.menu.setNull")} aria-label={t("database.grid.menu.setNull")} onClick={() => onChange(null)}>
            <Icon icon="lucide:circle-slash" width={13} />
          </button>
        )}
        {onNavigate && value !== null && value !== DEFAULT_VALUE && (
          <button type="button" className={ICON_BUTTON} title={t("database.grid.menu.navigateForeignKey") + " (F4)"} aria-label={t("database.grid.menu.navigateForeignKey")} onClick={onNavigate}>
            <Icon icon="lucide:arrow-right-to-line" width={13} />
          </button>
        )}
      </div>
    </div>
  );
}

const STATUS_TONE: Record<RowStatus, string> = {
  clean: "",
  updated: "text-(--t-accent)",
  inserted: "text-(--t-status-connected)",
  deleted: "text-(--t-status-error)",
};

export function RowDetailPanel(props: RowDetailPanelProps) {
  const { columns, kinds, engine, row, status } = props;
  const { t } = useTranslation();
  return (
    <aside aria-label={t("database.grid.detail.title")} className="w-[340px] shrink-0 flex flex-col min-h-0 border-l border-(--t-border) bg-(--t-bg-card)">
      <header className="flex items-center gap-1 h-9 pl-3 pr-1.5 border-b border-(--t-border)">
        <Icon icon="lucide:panel-right" width={14} className="text-(--t-text-dim)" />
        <span className="text-[13px] font-semibold truncate text-(--t-text-primary)">{props.title}</span>
        {status !== "clean" && <span className={`text-[11px] truncate ${STATUS_TONE[status]}`}>· {t("database.grid.rowStatus." + status)}</span>}
        <span className="ml-auto flex items-center">
          <button type="button" className={ICON_BUTTON} disabled={!props.onPrevious} onClick={props.onPrevious} title={t("database.grid.detail.previous")} aria-label={t("database.grid.detail.previous")}>
            <Icon icon="lucide:chevron-up" width={14} />
          </button>
          <button type="button" className={ICON_BUTTON} disabled={!props.onNext} onClick={props.onNext} title={t("database.grid.detail.next")} aria-label={t("database.grid.detail.next")}>
            <Icon icon="lucide:chevron-down" width={14} />
          </button>
          <button type="button" className={ICON_BUTTON} onClick={props.onClose} title={t("database.grid.detail.close") + " (Ctrl+Shift+D)"} aria-label={t("database.grid.detail.close")}>
            <Icon icon="lucide:x" width={14} />
          </button>
        </span>
      </header>
      {row === null ? (
        <p className="p-4 text-xs text-(--t-text-dim)">{t("database.grid.detail.empty")}</p>
      ) : (
        <div key={row} className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-3 px-3 py-3">
          {columns.map((column, index) => (
            <DetailField
              key={column.name + "\u0000" + index}
              column={column}
              kind={kinds[index]}
              engine={engine}
              value={props.value(index)}
              changed={props.changed(index)}
              block={props.editBlock(index)}
              onChange={(value) => props.onChange(index, value)}
              onNavigate={column.foreignKey && props.onNavigateForeignKey ? () => props.onNavigateForeignKey?.(index, props.value(index)) : undefined}
              notify={props.notify}
            />
          ))}
        </div>
      )}
    </aside>
  );
}
