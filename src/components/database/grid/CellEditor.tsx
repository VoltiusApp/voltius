// In-cell editors: a typed single-line input and a boolean switcher. Both
// commit on Enter/Tab/blur and cancel on Escape. Editing keys stay inside the
// editor; app chords (Ctrl+S, Ctrl+W, Ctrl+Tab, …) still bubble.
import { useEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { Cell, DatabaseEngine } from "@/lib/database/gridEdits";
import { booleanCell, booleanOf, isNumericKind, parseInput, type ParseResult, type ValueKind } from "./cellValues";
import type { PendingValue } from "./pendingChanges";

export type EditMove = "down" | "up" | "right" | "left" | "none";

export interface EditorCommonProps {
  engine: DatabaseEngine;
  original: PendingValue;
  /** False for NOT NULL columns. */
  nullable: boolean;
  onCommit: (value: Cell, move: EditMove) => void;
  onCancel: () => void;
  /** Called when focus leaves with a value that does not parse. */
  onDiscardInvalid: () => void;
}

const EDITING_CHORDS = new Set(["a", "c", "v", "x", "z", "y", "enter", "arrowleft", "arrowright", "arrowup", "arrowdown", "home", "end", "backspace", "delete"]);

/**
 * Keeps a key event inside an editor (so the grid does not also act on it)
 * unless it is an application chord such as Ctrl+S or Ctrl+Tab.
 */
export function isolateKey(e: React.KeyboardEvent): void {
  const chord = (e.ctrlKey || e.metaKey) && !EDITING_CHORDS.has(e.key.toLowerCase());
  if (!chord) e.stopPropagation();
}

function moveFor(e: React.KeyboardEvent): EditMove | null {
  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.key === "Enter") return e.shiftKey ? "up" : "down";
  if (e.key === "Tab") return e.shiftKey ? "left" : "right";
  return null;
}

/**
 * Commits or cancels exactly once (blur and keys race otherwise). Nothing is
 * committed on unmount: StrictMode re-runs effects, and the grid keeps the
 * edited row and column rendered while an editor is open.
 */
function useFinish(parse: () => ParseResult, props: EditorCommonProps) {
  const done = useRef(false);
  const latest = useRef({ parse, props });
  latest.current = { parse, props };
  return {
    commit(move: EditMove): ParseResult {
      const result = latest.current.parse();
      if (!result.ok || done.current) return result;
      done.current = true;
      latest.current.props.onCommit(result.value, move);
      return result;
    },
    commitWith(value: Cell, move: EditMove) {
      if (done.current) return;
      done.current = true;
      latest.current.props.onCommit(value, move);
    },
    cancel() {
      if (done.current) return;
      done.current = true;
      latest.current.props.onCancel();
    },
    blur() {
      if (done.current) return;
      const result = latest.current.parse();
      done.current = true;
      if (result.ok) latest.current.props.onCommit(result.value, "none");
      else latest.current.props.onDiscardInvalid();
    },
  };
}

const PICKER: Partial<Record<ValueKind, string>> = { date: "date", datetime: "datetime-local", time: "time" };

function DatePickerButton({ kind, onPick }: { kind: ValueKind; onPick: (text: string) => void }) {
  const { t } = useTranslation();
  const native = useRef<HTMLInputElement>(null);
  const type = PICKER[kind];
  if (!type) return null;
  return (
    <>
      <input
        ref={native}
        type={type}
        step={1}
        tabIndex={-1}
        aria-hidden
        className="absolute right-0 bottom-0 w-0 h-0 opacity-0 pointer-events-none"
        onChange={(e) => e.target.value && onPick(e.target.value.replace("T", " "))}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("database.grid.editor.pickDate")}
        title={t("database.grid.editor.pickDate")}
        className="shrink-0 w-6 h-full grid place-items-center text-(--t-text-dim) hover:text-(--t-accent)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => native.current?.showPicker?.()}
      >
        <Icon icon="lucide:calendar" width={13} />
      </button>
    </>
  );
}

export function InlineTextEditor(props: EditorCommonProps & { kind: ValueKind; initialText: string; selectAll: boolean }) {
  const { kind, initialText, selectAll, engine, original, nullable } = props;
  const { t } = useTranslation();
  const [text, setText] = useState(initialText);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const finish = useFinish(() => parseInput(text, kind, engine, original, nullable), props);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    if (selectAll) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  }, [selectAll]);

  const attempt = (move: EditMove) => {
    const result = finish.commit(move);
    if (!result.ok) setError(t("database.grid.editor.invalid." + result.error));
  };

  return (
    <div
      className={`absolute inset-0 z-[3] flex items-center bg-(--t-bg-input) shadow-[inset_0_0_0_2px_var(--g-edit-ring)] ${error ? "[--g-edit-ring:var(--t-status-error)]" : "[--g-edit-ring:var(--t-accent)]"}`}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <input
        ref={input}
        aria-label={t("database.grid.menu.edit")}
        aria-invalid={error !== null}
        value={text}
        inputMode={isNumericKind(kind) ? "decimal" : undefined}
        spellCheck={false}
        className={`flex-1 min-w-0 h-full px-2 bg-transparent outline-none select-text text-[13px] text-(--t-text-primary) ${isNumericKind(kind) ? "text-right tabular-nums" : ""}`}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          isolateKey(e);
          const move = moveFor(e);
          if (move) {
            e.preventDefault();
            attempt(move);
          } else if (e.key === "Escape") {
            e.preventDefault();
            finish.cancel();
          }
        }}
        onBlur={() => finish.blur()}
      />
      <DatePickerButton kind={kind} onPick={(value) => { setText(value); setError(null); input.current?.focus(); }} />
      {error && (
        <span role="alert" className="absolute left-0 top-full mt-1 z-[4] px-2 py-1 rounded-md text-[11px] whitespace-nowrap surface-float text-(--t-status-error)">
          {error}
        </span>
      )}
    </div>
  );
}

const CHOICE_SIZE = {
  cell: "h-5 px-1.5 rounded-[4px] text-[11px]",
  field: "h-7 px-2.5 rounded-md text-xs",
} as const;

/** true / false / NULL buttons, shared by the in-cell editor and the row detail panel. */
export function BooleanChoices({ value, nullable, disabled, size, onPick }: {
  value: boolean | null | undefined;
  nullable: boolean;
  disabled?: boolean;
  size: keyof typeof CHOICE_SIZE;
  onPick: (value: boolean | null) => void;
}) {
  const { t } = useTranslation();
  const choice = (label: string, v: boolean | null) => (
    <button
      type="button"
      tabIndex={size === "cell" ? -1 : undefined}
      disabled={disabled}
      aria-pressed={value === v}
      className={`${CHOICE_SIZE[size]} font-semibold border transition-colors disabled:opacity-50 ${value === v ? "bg-(--t-accent) text-(--t-on-accent) border-(--t-accent)" : "border-(--t-border) text-(--t-text-secondary) hover:border-(--t-border-hover)"}`}
      onMouseDown={(e) => size === "cell" && e.preventDefault()}
      onClick={() => onPick(v)}
    >
      {label}
    </button>
  );
  return (
    <>
      {choice("✓ " + t("database.grid.editor.true"), true)}
      {choice("✗ " + t("database.grid.editor.false"), false)}
      {nullable && choice(t("database.grid.null"), null)}
    </>
  );
}

export function BooleanEditor(props: EditorCommonProps) {
  const { engine, original, nullable } = props;
  const { t } = useTranslation();
  const [value, setValue] = useState<boolean | null>(() => booleanOf(original));
  const box = useRef<HTMLDivElement>(null);
  const toCell = (v: boolean | null): Cell => (v === null ? null : booleanCell(v, engine, original));
  const finish = useFinish(() => ({ ok: true, value: toCell(value) }), props);

  useEffect(() => box.current?.focus(), []);

  const pick = (next: boolean | null) => {
    setValue(next);
    finish.commitWith(toCell(next), "none");
  };

  return (
    <div
      ref={box}
      tabIndex={0}
      role="radiogroup"
      aria-label={t("database.grid.menu.edit")}
      className="absolute inset-0 z-[3] flex items-center justify-center gap-1 bg-(--t-bg-input) shadow-[inset_0_0_0_2px_var(--t-accent)] outline-none"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) finish.blur();
      }}
      onKeyDown={(e) => {
        isolateKey(e);
        if (e.ctrlKey || e.metaKey) return;
        const move = moveFor(e);
        const key = e.key.toLowerCase();
        if (move) finish.commit(move);
        else if (e.key === "Escape") finish.cancel();
        else if (key === " " || key === "arrowleft" || key === "arrowright") setValue((v) => !v);
        else if (["t", "y", "1"].includes(key)) setValue(true);
        else if (["f", "n", "0"].includes(key)) setValue(false);
        else if ((key === "delete" || key === "backspace") && nullable) setValue(null);
        else return;
        e.preventDefault();
      }}
    >
      <BooleanChoices value={value} nullable={nullable} size="cell" onPick={pick} />
    </div>
  );
}
