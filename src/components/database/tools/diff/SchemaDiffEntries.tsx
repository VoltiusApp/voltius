import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbDiffEntry, DbDiffKind, DbSchemaDiff } from "@/services/database";
import { diffGroups, scriptable } from "@/lib/database/diffModel";
import { tableLabel } from "@/lib/database/sql";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { formatNumber } from "@/utils/localeFormat";
import { tableIcon } from "@/lib/database/schemaObjects";
import { changeText, noteText } from "./diffText";

interface EntriesProps {
  diff: DbSchemaDiff;
  picked: ReadonlySet<number>;
  names: { source: string; target: string };
  locked: string | undefined;
  mobile: boolean;
  onPick: (indexes: readonly number[], on: boolean) => void;
}

const DETAIL = "px-3 text-xs";

function Tick({ checked, reason, label, onToggle, ...data }: {
  checked: boolean | "mixed"; reason: string | undefined; label: string; onToggle: () => void; "data-diff-tick"?: string;
}) {
  return (
    <button
      {...data}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={!!reason || undefined}
      title={reason}
      onClick={() => { if (!reason) onToggle(); }}
      className="shrink-0 p-1 -m-1 aria-disabled:opacity-50"
    >
      <CheckboxBox checked={checked} small />
    </button>
  );
}

function Entry({ entry, index, props }: { entry: DbDiffEntry; index: number; props: EntriesProps }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { diff, picked, names, locked, mobile, onPick } = props;
  const name = tableLabel(diff.targetEngine, entry.object);
  const summary = entry.kind === "alter"
    ? entry.changes.map((c) => changeText(t, c)).join(" · ")
    : t("database.schemaDiff.onlyIn", { name: entry.kind === "create" ? names.source : names.target });
  const reason = locked ?? (scriptable(entry) ? undefined : t("database.diff.notScriptable"));
  return (
    <li data-diff-entry={index} className={mobile ? "mx-3 my-1.5 rounded-lg border border-(--t-border) bg-(--t-bg-card)" : "border-b border-b-(--t-border)"}>
      <div className="flex items-start gap-2.5 px-3 py-2">
        <span className="mt-0.5">
          <Tick data-diff-tick={String(index)} checked={picked.has(index)} reason={reason} label={name} onToggle={() => onPick([index], !picked.has(index))} />
        </span>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex flex-1 min-w-0 items-start gap-2 text-left">
          <Icon icon={tableIcon({ kind: entry.view ? "view" : "table" })} width={14} className="shrink-0 mt-0.5 text-(--t-text-dim)" />
          <span className="flex-1 min-w-0">
            <span className="block truncate text-sm font-medium text-(--t-text-primary)">{name}</span>
            <span className={`block text-xs text-(--t-text-dim) ${open ? "wrap-break-word" : "truncate"}`}>{summary}</span>
          </span>
          {entry.notes.length > 0 && <Icon icon="lucide:triangle-alert" width={14} className="shrink-0 mt-0.5 text-(--t-status-warning)" />}
          <Icon icon="lucide:chevron-right" width={14} className={`shrink-0 mt-0.5 text-(--t-text-dim) transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
      </div>
      {open && (
        <div data-diff-details className="flex flex-col gap-2 pb-2.5 pl-9">
          {entry.kind === "alter" && (
            <ul className={`${DETAIL} list-disc pl-7 text-(--t-text-secondary)`}>
              {entry.changes.map((c, i) => <li key={i} className="wrap-break-word">{changeText(t, c)}</li>)}
            </ul>
          )}
          {entry.notes.map((note, i) => (
            <p key={i} data-diff-note={note.kind} className={`${DETAIL} flex items-start gap-1.5 text-(--t-status-warning)`}>
              <Icon icon="lucide:triangle-alert" width={12} className="shrink-0 mt-0.5" />
              <span className="min-w-0 wrap-break-word">{noteText(t, note)}</span>
            </p>
          ))}
          {entry.statements.length > 0 && (
            <pre className="mx-3 p-2 overflow-x-auto rounded bg-(--t-bg-input) text-xs font-mono text-(--t-text-primary)">
              {entry.statements.map((s) => s.sql).join("\n\n")}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

function Group({ kind, entries, props }: { kind: DbDiffKind; entries: { entry: DbDiffEntry; index: number }[]; props: EntriesProps }) {
  const { t } = useTranslation();
  const { picked, names, locked, onPick } = props;
  const pickable = entries.filter((e) => scriptable(e.entry)).map((e) => e.index);
  const ticked = pickable.filter((i) => picked.has(i)).length;
  const hint = kind === "alter" ? t("database.schemaDiff.groupHint.alter") : t("database.schemaDiff.onlyIn", { name: kind === "create" ? names.source : names.target });
  const title = t(`database.schemaDiff.group.${kind}`);
  return (
    <li data-diff-group={kind}>
      <div className="sticky top-0 z-10 flex items-center gap-2.5 px-3 py-2 border-b border-b-(--t-border) bg-(--t-bg-card)">
        <Tick
          data-diff-tick={kind}
          checked={ticked === 0 ? false : ticked === pickable.length ? true : "mixed"}
          reason={locked ?? (pickable.length ? undefined : t("database.diff.notScriptable"))}
          label={title}
          onToggle={() => onPick(pickable, ticked !== pickable.length)}
        />
        <span className="text-sm font-semibold text-(--t-text-primary)">{title}</span>
        <span className="text-xs tabular-nums text-(--t-text-dim)">{formatNumber(entries.length)}</span>
        <span className="min-w-0 truncate text-xs text-(--t-text-dim)">· {hint}</span>
      </div>
      <ul className={props.mobile ? "py-1" : undefined}>
        {entries.map(({ entry, index }) => <Entry key={index} entry={entry} index={index} props={props} />)}
      </ul>
    </li>
  );
}

export function SchemaDiffEntries(props: EntriesProps) {
  return (
    <ul data-diff-entries className="flex-1 min-h-0 overflow-y-auto">
      {diffGroups(props.diff).map((group) => <Group key={group.kind} kind={group.kind} entries={group.entries} props={props} />)}
    </ul>
  );
}
