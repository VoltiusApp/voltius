import { useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { removeItem, restoreItem, type DraftColumn, type DraftItem, type DraftItemKind, type TableDraft } from "@/lib/database/designModel";
import { DropdownMenuItem } from "@/components/shared/DropdownMenuItem";
import { formIdentifierProps, formInputStyle } from "@/components/shared/Panel";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { Toggle } from "@/components/shared/Toggle";
import { EditButton } from "../shared/useResultEditing";
import { SectionFrame, SUBGRID_ROW } from "../shared/detailSections";
import { rowSurface } from "../shared/ResultCell";
import { reasonTitle } from "@/components/shared/greyed";

export type DraftEdit = (edit: (draft: TableDraft) => TableDraft) => void;

export type Lock = string | boolean;

export interface Choice { value: string; label: string }

const FIELD = "form-input w-full min-w-0 h-7 px-2 rounded-md text-xs text-ellipsis focus:outline-hidden aria-disabled:opacity-50 aria-disabled:cursor-not-allowed";
const STRUCK = "[&_input]:line-through [&_[data-form-select]]:line-through [&_[data-columns-select]]:line-through";

export const ACTION_COLUMN = "4.5rem";

export const NAME_COLUMN = "12rem";

export const blankToNull = (value: string) => (value.trim() ? value : null);

export function useDesignText() {
  const { t } = useTranslation();
  return { t, head: (key: string) => t(`database.design.head.${key}`) };
}

const why = (lock: Lock | undefined) => (typeof lock === "string" ? lock : undefined);

export const frozen = (item: DraftItem & { editable?: boolean }) => item.removed || item.editable === false;

export const columnChoices = (t: TFunction, columns: DraftColumn[], keep: readonly string[] = []): Choice[] =>
  columns.filter((c) => !c.removed || keep.includes(c.key)).map((c) => ({ value: c.key, label: c.name || t("database.table.unnamed") }));

export function DraftInput({ label, value, onChange, lock, placeholder, title, className = "" }: {
  label: string; value: string; onChange: (value: string) => void; lock?: Lock; placeholder?: string; title?: string; className?: string;
}) {
  const start = useRef(value);
  return (
    <input
      aria-label={label}
      aria-disabled={!!lock || undefined}
      readOnly={!!lock}
      className={`${FIELD} font-mono ${className}`}
      style={formInputStyle}
      value={value}
      placeholder={placeholder}
      {...reasonTitle(why(lock), title ?? (value || undefined))}
      onFocus={() => { start.current = value; }}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || lock) return;
        e.preventDefault();
        e.stopPropagation();
        if (value !== start.current) onChange(start.current);
        e.currentTarget.blur();
      }}
      {...formIdentifierProps}
    />
  );
}

export function SwitchCell({ label, checked, onChange, lock }: { label: string; checked: boolean; onChange: (on: boolean) => void; lock?: Lock }) {
  return (
    <span className="flex" {...reasonTitle(why(lock))} aria-disabled={!!lock || undefined}>
      <Toggle aria-label={label} checked={checked} disabled={!!lock} onChange={onChange} />
    </span>
  );
}

export function ColumnsSelect({ label, choices, value, onChange, lock }: {
  label: string; choices: Choice[]; value: string[]; onChange: (value: string[]) => void; lock?: Lock;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const name = (v: string) => choices.find((c) => c.value === v)?.label ?? v;
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-columns-select
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-disabled={!!lock || undefined}
        {...reasonTitle(why(lock))}
        className={`${FIELD} flex items-center gap-1 text-left`}
        style={formInputStyle}
        onClick={() => { if (!lock) setOpen(!open); }}
      >
        <span className="flex flex-1 min-w-0 items-center gap-1 overflow-hidden">
          {value.length ? value.map((v) => (
            <span key={v} className="shrink-0 px-1.5 py-px rounded-md font-mono text-[0.6875rem] bg-(--t-bg-input) text-(--t-text-primary)">{name(v)}</span>
          )) : <span className="truncate text-(--t-text-dim)">{t("database.design.pickColumns")}</span>}
        </span>
        <Icon icon="lucide:chevron-down" width={12} className="shrink-0 text-(--t-text-dim)" />
      </button>
      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={anchor} title={label} width="content" minWidth="10rem">
        {choices.map((c) => (
          <DropdownMenuItem key={c.value} label={c.label} iconSize={15} checked={value.includes(c.value)} onClick={() => toggle(c.value)} />
        ))}
      </PickerSurface>
    </>
  );
}

export function ItemColumns({ draft, item, onChange }: {
  draft: TableDraft; item: DraftItem & { columns: string[]; editable: boolean }; onChange: (columns: string[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <ColumnsSelect label={t("database.table.head.columns")} choices={columnChoices(t, draft.columns, item.columns)} value={item.columns} lock={frozen(item)} onChange={onChange} />
  );
}

export function DesignSection({ sectionKey, label, heads, template, add, children, ...rest }: {
  sectionKey: string;
  label: string;
  heads: readonly string[];
  template: string;
  add: { label: string; block?: string | null; onAdd: () => void } | null;
  children: ReactNode;
  onMouseUp?: () => void;
  onMouseLeave?: () => void;
}) {
  return (
    <div data-design-section={sectionKey} className="grid gap-x-3" style={{ gridTemplateColumns: template }} {...rest}>
      <SectionFrame sectionKey={sectionKey} label={label} heads={heads}>
        {children}
        {add && (
          <div className="col-span-full px-4 py-1.5">
            <EditButton data-design-add={sectionKey} icon="lucide:plus" label={add.label} block={add.block} onClick={add.onAdd} />
          </div>
        )}
      </SectionFrame>
    </div>
  );
}

function ReasonIcon({ icon, text, className, ...data }: { icon: string; text: string; className: string; "data-design-locked"?: boolean }) {
  return (
    <span {...data} role="img" className={`flex shrink-0 ${className}`} title={text} aria-label={text}>
      <Icon icon={icon} width={14} />
    </span>
  );
}

export function DesignRow({ kind, item, edit, issue, drag, children }: {
  kind: DraftItemKind;
  item: DraftItem & { editable?: boolean };
  edit: DraftEdit;
  issue?: string;
  drag?: { props: HTMLAttributes<HTMLDivElement>; style: CSSProperties; handle: ReactNode };
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const state = item.removed ? "deleted" : item.original === null ? "added" : "clean";
  const locked = item.editable === false;
  const action = item.removed
    ? { icon: "lucide:undo-2", label: t("database.design.restore"), run: restoreItem }
    : { icon: "lucide:trash-2", label: t("common.action.remove"), run: removeItem };
  return (
    <div
      data-design-row={item.key}
      data-design-state={locked ? "locked" : state}
      {...drag?.props}
      className={`${SUBGRID_ROW} relative py-1.5 ${item.removed ? `${STRUCK} opacity-70` : ""}`}
      style={{ ...rowSurface(state, { background: "transparent" }), ...drag?.style }}
    >
      {drag && <span className="absolute left-0.5 top-1/2 -translate-y-1/2 flex">{drag.handle}</span>}
      {children}
      <span className="flex items-center justify-end gap-1.5">
        {issue && <ReasonIcon icon="lucide:triangle-alert" text={issue} className="text-(--t-status-warning)" />}
        {locked ? (
          <ReasonIcon data-design-locked icon="lucide:lock" text={t("database.design.reason.notEditable")} className="text-(--t-text-dim)" />
        ) : (
          <EditButton compact icon={action.icon} label={action.label} aria-label={action.label} onClick={() => edit((d) => action.run(d, kind, item.key))} />
        )}
      </span>
    </div>
  );
}
