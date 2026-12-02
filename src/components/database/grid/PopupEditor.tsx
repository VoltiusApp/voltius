// Floating editor anchored to a cell for values that do not fit a single line:
// multi-line text, JSON (formatted, validated), enum choices and binary data.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { fitWithin, isInMenuPortal } from "@/components/shared/ContextMenu";
import { userFacingReason } from "@/services/errorReason";
import type { Cell, DatabaseEngine } from "@/lib/database/gridEdits";
import { BinaryActions } from "./BinaryActions";
import { isolateKey } from "./CellEditor";
import { enumOptions, hexDump, parseInput, reformatJson, type ParseResult, type ValueKind } from "./cellValues";
import type { PendingValue } from "./pendingChanges";
import type { Notify } from "./useGridActions";
import type { GridColumn } from "./types";

export type PopupMode = "multiline" | "json" | "binary" | "enum";

export interface PopupEditorProps {
  mode: PopupMode;
  kind: ValueKind;
  column: GridColumn;
  original: PendingValue;
  initialText: string;
  anchor: { left: number; top: number; bottom: number; width: number };
  engine: DatabaseEngine;
  readOnly: boolean;
  onCommit: (value: Cell) => void;
  onCancel: () => void;
  notify: Notify;
}

const MIN_WIDTH = 380;
const MAX_WIDTH = 640;
const HEX_PREVIEW_BYTES = 4096;

function jsonError(text: string): string | null {
  if (!text.trim()) return null;
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    return userFacingReason(error);
  }
}

function moveOptionFocus(dialog: HTMLElement, step: number) {
  const options = [...dialog.querySelectorAll<HTMLElement>('[role="option"]')];
  const index = options.indexOf(document.activeElement as HTMLElement);
  options[Math.max(0, Math.min(options.length - 1, index + step))]?.focus();
}

function usePlacement(anchor: PopupEditorProps["anchor"]) {
  const ref = useRef<HTMLDivElement>(null);
  const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, anchor.width));
  const [top, setTop] = useState(anchor.bottom + 4);
  useLayoutEffect(() => {
    const height = ref.current?.getBoundingClientRect().height ?? 0;
    const below = anchor.bottom + 4;
    setTop(below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 4) : below);
  }, [anchor.bottom, anchor.top]);
  return { ref, width, top, left: fitWithin(anchor.left, width, window.innerWidth) };
}

function EnumList({ options, value, nullable, onPick }: {
  options: string[];
  value: string | null;
  nullable: boolean;
  onPick: (value: string | null) => void;
}) {
  const { t } = useTranslation();
  const all: (string | null)[] = nullable ? [...options, null] : options;
  return (
    <div role="listbox" aria-label={t("database.grid.editor.choose")} className="max-h-64 overflow-y-auto p-1">
      {all.map((option) => (
        <button
          key={option ?? "\0null"}
          type="button"
          role="option"
          aria-selected={option === value}
          className="w-full flex items-center gap-2 h-7 px-2 rounded-md text-left text-[13px] text-(--t-text-primary) hover:bg-(--t-bg-card-hover) aria-selected:text-(--t-accent)"
          onClick={() => onPick(option)}
        >
          <Icon icon="lucide:check" width={13} className={option === value ? "" : "invisible"} />
          {option ?? <span className="text-(--t-text-dim) text-[11px] font-semibold">{t("database.grid.null")}</span>}
        </button>
      ))}
    </div>
  );
}

export function PopupEditor(props: PopupEditorProps) {
  const { mode, kind, column, original, engine, readOnly, notify } = props;
  const { t } = useTranslation();
  const [text, setText] = useState(props.initialText);
  const [bytes, setBytes] = useState<Uint8Array | null>(original instanceof Uint8Array ? original : null);
  const [error, setError] = useState<string | null>(null);
  const place = usePlacement(props.anchor);
  const area = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ apply: () => {}, cancel: props.onCancel });

  const nullable = column.nullable !== false;
  const parse = (): ParseResult => {
    if (mode === "binary") return { ok: true, value: bytes };
    return parseInput(text, kind, engine, original, nullable);
  };
  // Closing without an edit must not create an update (JSON is shown re-indented).
  const unchanged = mode === "binary" ? bytes === original : text === props.initialText;
  const apply = () => {
    if (readOnly || unchanged) return props.onCancel();
    const result = parse();
    if (result.ok) props.onCommit(result.value);
    else setError(t("database.grid.editor.invalid." + result.error));
  };
  latest.current = { apply, cancel: props.onCancel };

  useEffect(() => {
    const dialog = place.ref.current;
    const target =
      area.current ??
      dialog?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
      dialog?.querySelector<HTMLElement>('[role="option"]') ??
      dialog;
    target?.focus();
    const outside = (e: MouseEvent) => {
      if (place.ref.current?.contains(e.target as Node) || isInMenuPortal(e.target)) return;
      latest.current.apply();
    };
    window.addEventListener("mousedown", outside, true);
    return () => window.removeEventListener("mousedown", outside, true);
  }, [place.ref]);

  const liveJsonError = mode === "json" ? jsonError(text) : null;
  const hint = mode === "multiline" || mode === "json" ? t("database.grid.editor.multilineHint") : t("database.grid.editor.hint");

  return createPortal(
    <div
      ref={place.ref}
      role="dialog"
      aria-label={column.name}
      tabIndex={-1}
      data-menu-portal=""
      className="surface-float fixed z-100 flex flex-col overflow-hidden outline-none"
      style={{ left: place.left, top: place.top, width: place.width }}
      onKeyDown={(e) => {
        isolateKey(e);
        if (e.key === "Escape") {
          e.preventDefault();
          props.onCancel();
        } else if (mode === "enum" && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          moveOptionFocus(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
        } else if (e.key === "Enter" && mode !== "enum" && (e.ctrlKey || e.metaKey || e.target === e.currentTarget)) {
          // Plain Enter on a focused button keeps its native click.
          e.preventDefault();
          apply();
        }
      }}
    >
      <div className="flex items-center gap-2 h-9 px-3 border-b border-(--t-border)">
        <span className="text-[13px] font-semibold truncate text-(--t-text-primary)">{column.name}</span>
        <span className="text-[11px] font-mono truncate text-(--t-text-dim)">{column.type}</span>
        {mode === "json" && (
          <span className={`ml-auto text-[11px] truncate ${liveJsonError ? "text-(--t-status-error)" : "text-(--t-status-connected)"}`}>
            {liveJsonError ?? t("database.grid.editor.valid")}
          </span>
        )}
        {mode === "json" && !readOnly && (
          <button
            type="button"
            className="shrink-0 h-6 px-2 rounded-md text-[11px] font-medium border border-(--t-border) text-(--t-text-secondary) hover:border-(--t-border-hover) disabled:opacity-40"
            disabled={liveJsonError !== null || !text.trim()}
            onClick={() => setText(reformatJson(text, 2))}
          >
            {t("database.grid.editor.format")}
          </button>
        )}
      </div>

      {(mode === "multiline" || mode === "json") && (
        <textarea
          ref={area}
          value={text}
          readOnly={readOnly}
          spellCheck={false}
          aria-label={column.name}
          aria-invalid={error !== null}
          rows={mode === "json" ? 14 : 9}
          className={`w-full resize-y px-3 py-2 bg-(--t-bg-input) outline-none text-(--t-text-primary) ${mode === "json" ? "font-mono text-[12px]" : "text-[13px]"}`}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
      )}

      {mode === "enum" && (
        <EnumList
          options={enumOptions(column.type)}
          value={typeof original === "string" ? original : null}
          nullable={nullable}
          onPick={(value) => (readOnly ? props.onCancel() : props.onCommit(value))}
        />
      )}

      {mode === "binary" && (
        <div className="flex flex-col gap-2 p-3">
          <div className="flex items-center gap-2 text-xs text-(--t-text-secondary)">
            <Icon icon="lucide:binary" width={14} />
            {bytes ? t("database.grid.editor.binary.size", { count: bytes.length }) : t("database.grid.null")}
            {bytes && bytes.length > HEX_PREVIEW_BYTES && (
              <span className="text-(--t-text-dim)">· {t("database.grid.editor.binary.preview", { count: HEX_PREVIEW_BYTES })}</span>
            )}
          </div>
          <pre className="max-h-60 overflow-auto rounded-md p-2 font-mono text-[11px] leading-[1.45] bg-(--t-bg-input) text-(--t-text-secondary) whitespace-pre">
            {bytes?.length ? hexDump(bytes, HEX_PREVIEW_BYTES) : t("database.grid.editor.binary.empty")}
          </pre>
          <div className="flex items-center gap-1.5">
            <BinaryActions bytes={bytes} fileName={column.name + ".bin"} canLoad={!readOnly} onLoad={setBytes} notify={notify} />
            {!readOnly && nullable && (
              <button
                type="button"
                className="ml-auto h-7 px-2.5 rounded-md text-xs font-medium border border-(--t-border) text-(--t-text-secondary) hover:border-(--t-border-hover)"
                onClick={() => setBytes(null)}
              >
                {t("database.grid.menu.setNull")}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 h-10 px-3 border-t border-(--t-border)">
        <span className="text-[11px] text-(--t-text-dim) truncate">{error ?? hint}</span>
        <button
          type="button"
          className="ml-auto h-7 px-3 rounded-md text-xs font-medium text-(--t-text-secondary) hover:bg-(--t-bg-card-hover)"
          onClick={props.onCancel}
        >
          {t("database.grid.editor.cancel")}
        </button>
        {!readOnly && mode !== "enum" && (
          <button
            type="button"
            className="h-7 px-3 rounded-md text-xs font-semibold bg-(--t-accent) text-(--t-on-accent) hover:bg-(--t-accent-hover) disabled:opacity-50"
            disabled={mode === "json" && liveJsonError !== null}
            onClick={apply}
          >
            {t("database.grid.editor.apply")}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

