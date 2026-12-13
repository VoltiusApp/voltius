import { Fragment, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbValue } from "@/services/database";
import { cellText, type ColumnKind } from "@/lib/database/values";
import { matchRanges } from "@/lib/database/results";
import { formatNumber } from "@/utils/localeFormat";
import { cellRefusal, valueText, type CellRefusal, type GridRow, type RowState } from "@/lib/database/editing";
import { formIdentifierProps } from "@/components/shared/Panel";
import { tint } from "@/components/shared/ListGrid";
import { reasonTitle } from "@/components/shared/greyed";

const MATCH_STYLE = {
  backgroundColor: "color-mix(in srgb, var(--t-terminal-yellow) 20%, transparent)",
  outline: "1px solid var(--t-terminal-yellow)",
  borderRadius: 1,
  color: "inherit",
};

export function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  let at = 0;
  return (
    <>
      {ranges.map(([from, to]) => {
        const before = text.slice(at, from);
        at = to;
        return (
          <Fragment key={from}>
            {before}
            <mark style={MATCH_STYLE}>{text.slice(from, to)}</mark>
          </Fragment>
        );
      })}
      {text.slice(at)}
    </>
  );
}

const PLACEHOLDER_CLASS = "text-xs truncate italic min-w-0 text-(--t-text-muted) opacity-70";

export const KIND_CLASS: Record<ColumnKind, string> = {
  number: "text-sm tabular-nums text-(--t-text-primary)",
  mono: "text-xs font-mono text-left",
  text: "text-sm text-(--t-text-primary)",
};

export function ResultCell({ value, kind, query, selected = false, alignNumbers = true, className = "" }: {
  value: DbValue; kind: ColumnKind; query: string; selected?: boolean; alignNumbers?: boolean; className?: string;
}) {
  const { t } = useTranslation();
  if (value.t === "null") return <span className={`${PLACEHOLDER_CLASS} ${className}`}>{t("database.workspace.results.null")}</span>;
  const text = cellText(value);
  if (value.t === "bool") {
    const color = value.v ? "var(--t-status-connected)" : "var(--t-text-dim)";
    return (
      <span data-db-bool={text} className={`flex items-center gap-1 min-w-0 text-xs font-mono ${className}`} style={{ color }}>
        <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
        <span className="truncate"><Highlight text={text} query={query} /></span>
      </span>
    );
  }
  return (
    <span
      className={`truncate min-w-0 ${KIND_CLASS[kind]} ${alignNumbers && kind === "number" ? "text-right" : ""} ${className}`}
      style={kind === "mono" ? { color: selected ? "var(--t-text-secondary)" : "var(--t-text-dim)" } : undefined}
      title={cellTitle(value, text, t)}
    >
      <Highlight text={text} query={query} />
    </span>
  );
}

function cellTitle(value: DbValue, text: string, t: TFunction): string | undefined {
  if (value.t === "bytes") return t("database.workspace.results.bytes", { count: value.v.len });
  if (value.t === "text_preview") return t("database.workspace.results.preview", { count: value.v.len, n: formatNumber(value.v.len) });
  return text.length > 40 ? text : undefined;
}

export interface CellEditing {
  columnEditable: readonly boolean[];
  nullable: readonly boolean[];
  /** Why nothing in the result can be edited, or null. */
  blocked: string | null;
}

const REFUSAL_KEY: Record<CellRefusal, string> = {
  deleted: "database.workspace.edit.deletedRow",
  readOnly: "database.workspace.edit.readOnlyColumn",
  preview: "database.table.previewLoading",
};

export function cellBlock(editing: CellEditing, row: GridRow, col: number, t: TFunction): string | null {
  if (editing.blocked) return editing.blocked;
  const refusal = cellRefusal(!!editing.columnEditable[col], row, col);
  return refusal && t(REFUSAL_KEY[refusal]);
}

const STATE_COLOR: Partial<Record<RowState, string>> = { added: "var(--t-status-connected)", deleted: "var(--t-status-error)" };
export const EDITED_CELL_STYLE: CSSProperties = { background: tint(16, "var(--t-status-warning)") };

export const stateColor = (state: RowState): string | undefined => STATE_COLOR[state];

/** A new or deleted row's tint and edge, under the selection's surface when selected. */
export function rowSurface(state: RowState, base: CSSProperties): CSSProperties {
  const color = stateColor(state);
  if (!color) return base;
  const background = base.background === "transparent" ? tint(8, color) : base.background;
  return { ...base, background, boxShadow: `inset 3px 0 0 ${color}` };
}

export function NullToggle({ pressed, nullable, onToggle, className }: {
  pressed: boolean; nullable: boolean; onToggle: () => void; className: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-disabled={!nullable || undefined}
      {...reasonTitle(!nullable && t("database.workspace.edit.notNullable"), t("database.workspace.edit.nullTip"))}
      className={`shrink-0 rounded font-semibold tracking-wider aria-disabled:opacity-50 aria-disabled:cursor-not-allowed ${className}`}
      style={pressed
        ? { background: tint(20), color: "var(--t-accent)" }
        : { background: "var(--t-bg-input)", color: "var(--t-text-dim)" }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => nullable && onToggle()}
    >
      {t("database.workspace.results.null")}
    </button>
  );
}

/** Text or NULL being typed for a value; `dirty` tells a real change from an untouched field. */
function useValueDraft(value: DbValue) {
  const [text, setText] = useState(valueText(value) ?? "");
  const [isNull, setNull] = useState(value.t === "null");
  const dirty = useRef(false);
  return {
    text: isNull ? "" : text,
    isNull,
    dirty,
    type: (next: string) => { dirty.current = true; setNull(false); setText(next); },
    toggleNull: () => { dirty.current = true; setNull((n) => !n); },
    value: (): string | null => (isNull ? null : text),
  };
}

function CellEditor({ value, nullable, onFinish }: { value: DbValue; nullable: boolean; onFinish: (value?: string | null) => void }) {
  const { t } = useTranslation();
  const draft = useValueDraft(value);
  const done = useRef(false);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    onFinish(commit && draft.dirty.current ? draft.value() : undefined);
  };
  return (
    <div className="flex items-center gap-1 flex-1 min-w-0" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <input
        autoFocus
        aria-label={t("database.workspace.edit.cellLabel")}
        className="flex-1 min-w-0 h-6 px-1.5 rounded text-sm bg-(--t-bg-input) text-(--t-text-primary) outline-none"
        style={{ boxShadow: "inset 0 0 0 1px var(--t-accent)" }}
        value={draft.text}
        placeholder={draft.isNull ? t("database.workspace.results.null") : undefined}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => draft.type(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key !== "Enter" && e.key !== "Escape") return;
          e.preventDefault();
          finish(e.key === "Enter");
        }}
        onBlur={() => finish(true)}
        {...formIdentifierProps}
      />
      <NullToggle pressed={draft.isNull} nullable={nullable} onToggle={draft.toggleNull} className="h-6 px-1.5 text-[10px]" />
    </div>
  );
}

export function StagedCell({ row, col, value, kind, query, selected, active = false, editing = false, nullable = false, alignNumbers, className = "", onClick, onDoubleClick, onContextMenu, onFinish }: {
  row: GridRow;
  col: number;
  value: DbValue;
  kind: ColumnKind;
  query: string;
  selected: boolean;
  active?: boolean;
  editing?: boolean;
  nullable?: boolean;
  alignNumbers?: boolean;
  className?: string;
  onClick?: (e: MouseEvent) => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
  onFinish?: (value?: string | null) => void;
}) {
  const { t } = useTranslation();
  const edited = row.state !== "added" && row.edited.has(col);
  const style: CSSProperties = {
    ...(edited ? EDITED_CELL_STYLE : {}),
    ...(active ? { boxShadow: "inset 0 0 0 1px var(--t-accent)" } : {}),
  };
  let content;
  if (editing) content = <CellEditor value={value} nullable={nullable} onFinish={(v) => onFinish?.(v)} />;
  else if (row.unset.has(col)) content = <span className={PLACEHOLDER_CLASS}>{t("database.workspace.edit.default")}</span>;
  else content = <ResultCell value={value} kind={kind} query={query} selected={selected} alignNumbers={alignNumbers} className="w-full" />;
  return (
    <div
      className={`min-w-0 flex items-center self-stretch rounded-sm ${row.state === "deleted" ? "line-through opacity-60" : ""} ${className}`}
      style={style}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      {content}
    </div>
  );
}
