import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { EditorView } from "@codemirror/view";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { useIsMobile } from "@/utils/platform";
import { searchMatcher } from "@/utils/search";
import { BUILT_IN_VARIABLES, VARIABLE_GROUPS, builtInScope } from "@/services/snippetVariables";
import { formatVariable, type VarType, type VariableDraft } from "@/services/snippetParser";

const TYPES: VarType[] = ["text", "number", "password", "boolean", "choice"];
const NAME = /^[A-Za-z_][\w-]*$/;

/** Insert at the editor's cursor; the editor reports the change through its own onChange. */
export function insertAtCursor(view: EditorView | null | undefined, text: string) {
  if (!view) return;
  view.dispatch(view.state.replaceSelection(text));
  view.focus();
}

export function useEditorInsert() {
  const viewRef = useRef<EditorView | null>(null);
  const onCreateEditor = useCallback((view: EditorView) => { viewRef.current = view; }, []);
  const insert = useCallback((text: string) => insertAtCursor(viewRef.current, text), []);
  return { onCreateEditor, insert };
}

const rowClass = "w-full flex items-start gap-3 px-3 py-2 rounded-lg text-left transition-colors hover:bg-(--t-bg-card-hover) disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent";

/** `sudoBlocked`: the sudo password only works as the whole snippet, so it is greyed out once there is other content. */
export function VariableButton({ onInsert, sudoBlocked, large }: { onInsert: (token: string) => void; sudoBlocked: boolean; large?: boolean }) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [query, setQuery] = useState("");

  const close = () => { setOpen(false); setAsking(false); setQuery(""); };
  const pick = (token: string) => { onInsert(token); close(); };

  const groups = useMemo(() => {
    const match = searchMatcher(query.trim().toLowerCase());
    return VARIABLE_GROUPS
      .map((group) => ({ group, vars: BUILT_IN_VARIABLES.filter((v) => v.group === group && match(v.value, t(v.descKey))) }))
      .filter((g) => g.vars.length > 0);
  }, [query, t]);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open}
        className={large
          ? "h-10 px-1 flex items-center gap-1.5 text-sm font-medium text-(--t-accent)"
          : "flex items-center gap-1 text-xs px-2 py-0.5 rounded-md transition-colors hover:bg-(--t-bg-elevated) text-(--t-text-dim)"}
      >
        <Icon icon="lucide:braces" width={large ? 16 : 13} />
        {t("snippets.variable.button")}
      </button>
      <PickerSurface open={open} onClose={close} anchorRef={anchorRef} title={t("snippets.variable.title")} width={340} align="right" maxHeight={540}>
        {asking ? (
          <AskVariableForm submitLabel={t("snippets.variable.insert")} onSubmit={pick} onBack={() => setAsking(false)} />
        ) : (
          <>
            <input
              autoFocus={!isMobile}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("snippets.variable.search")}
              className={`${formInputClass} mb-1`}
              style={formInputStyle}
            />
            {groups.map(({ group, vars }) => (
              <div key={group} className="flex flex-col">
                <div className="px-3 pt-2 pb-1 text-[11px] font-semibold text-(--t-text-dim)">{t(`snippets.variable.groups.${group}`)}</div>
                {vars.map((v) => {
                  const blocked = v.scope === "sudo" && sudoBlocked;
                  return (
                    <button key={v.value} type="button" disabled={blocked} onClick={() => pick(`{{${v.value}}}`)} className={rowClass}>
                      <span className="flex-1 min-w-0">
                        <span className="block font-mono text-xs text-(--t-accent) truncate">{`{{${v.value}}}`}</span>
                        <span className="block text-xs text-(--t-text-dim)">{blocked ? t("snippets.variable.sudoWholeOnly") : t(v.descKey)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
            {groups.length === 0 && <p className="px-3 py-2 text-xs text-(--t-text-dim)">{t("snippets.variable.noMatch")}</p>}
            <div className="my-1 border-t border-t-(--t-bg-card-hover)" />
            <button type="button" onClick={() => setAsking(true)} className={`${rowClass} items-center`}>
              <Icon icon="lucide:message-square-text" width={15} className="text-(--t-accent) shrink-0" />
              <span className="flex-1 min-w-0">
                <span className="block text-xs font-medium text-(--t-text-primary)">{t("snippets.variable.ask")}</span>
                <span className="block text-xs text-(--t-text-dim)">{t("snippets.variable.askHint")}</span>
              </span>
              <Icon icon="lucide:chevron-right" width={14} className="text-(--t-text-dim) shrink-0" />
            </button>
          </>
        )}
      </PickerSurface>
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className={formLabelClass} style={formLabelStyle}>{label}</label>
      {children}
    </div>
  );
}

export function AskVariableForm({ initial, submitLabel, onSubmit, onBack }: {
  initial?: VariableDraft;
  submitLabel: string;
  onSubmit: (token: string) => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? "");
  const [type, setType] = useState<VarType>(initial?.type ?? "text");
  const [value, setValue] = useState(initial?.type === "choice" ? (initial.choices ?? []).join(", ") : initial?.default ?? "");
  const [label, setLabel] = useState(initial?.label ?? "");

  const trimmed = name.trim();
  const nameError = !trimmed ? null
    : builtInScope(trimmed) ? t("snippets.variable.nameReserved")
    : !NAME.test(trimmed) ? t("snippets.variable.nameInvalid")
    : null;
  const hasValue = type !== "password" && type !== "boolean";
  const token = formatVariable({
    name: trimmed || t("snippets.variable.namePlaceholder"),
    type,
    label,
    ...(type === "choice" ? { choices: value.split(",") } : { default: hasValue ? value : undefined }),
  });
  const canSubmit = !!trimmed && !nameError && (type !== "choice" || value.split(",").some((c) => c.trim()));

  return (
    <form
      className="flex flex-col gap-3 p-1.5"
      onSubmit={(e) => { e.preventDefault(); if (canSubmit) onSubmit(token); }}
    >
      {onBack && (
        <button type="button" onClick={onBack} className="self-start flex items-center gap-1 text-xs text-(--t-text-dim) hover:text-(--t-text-primary)">
          <Icon icon="lucide:chevron-left" width={14} /> {t("snippets.variable.ask")}
        </button>
      )}
      <Field label={t("snippets.variable.name")}>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("snippets.variable.namePlaceholder")} className={`${formInputClass} font-mono`} style={formInputStyle} />
        {nameError && <p className="mt-1 text-xs text-(--t-status-error)">{nameError}</p>}
      </Field>
      <Field label={t("snippets.variable.type")}>
        <div className="flex flex-wrap gap-1.5">
          {TYPES.map((ty) => (
            <button key={ty} type="button" onClick={() => setType(ty)} aria-pressed={type === ty} className="text-xs px-2.5 py-1 rounded-md" style={selectableChipStyle(type === ty)}>
              {t(`snippets.variable.types.${ty}`)}
            </button>
          ))}
        </div>
      </Field>
      {hasValue && (
        <Field label={type === "choice" ? t("snippets.variable.choices") : t("snippets.variable.default")}>
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={type === "choice" ? "dev, staging, prod" : t("snippets.variable.optional")}
            className={formInputClass}
            style={formInputStyle}
          />
        </Field>
      )}
      <Field label={t("snippets.variable.label")}>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("snippets.variable.optional")} className={formInputClass} style={formInputStyle} />
      </Field>
      <code className="block font-mono text-xs px-2 py-1.5 rounded-md bg-(--t-bg-elevated) text-(--t-accent) break-all">{token}</code>
      <button
        type="submit"
        disabled={!canSubmit}
        className="h-9 rounded-lg text-sm font-medium bg-(--t-accent) text-(--t-on-accent) hover:opacity-85 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {submitLabel}
      </button>
    </form>
  );
}

/** A detected prompt variable; clicking opens the form to change its type, default or label everywhere it appears. */
export function VariableChip({ variable, onReplace }: { variable: VariableDraft & { dynamic: boolean }; onReplace: (token: string) => void }) {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const chip = (
    <>
      <span>{variable.name}</span>
      <span className="font-sans" style={{ color: "var(--t-text-dim)" }}>{variable.dynamic ? t("snippets.form.autoBadge") : variable.type}</span>
    </>
  );
  const chipClass = "inline-flex items-center gap-1 text-xs font-mono px-1.5 py-0.5 rounded-sm";
  if (variable.dynamic) {
    return (
      <span className={chipClass} style={{ background: "color-mix(in srgb, var(--t-accent) 15%, transparent)", color: "var(--t-accent)", border: "1px solid var(--t-border)" }}>
        {chip}
      </span>
    );
  }
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        title={t("snippets.variable.edit")}
        className={`${chipClass} hover-edge`}
        style={{ background: "var(--t-bg-elevated)", color: "var(--t-text-primary)", border: "1px solid var(--t-border)" }}
      >
        {chip}
        <Icon icon="lucide:pencil" width={10} className="text-(--t-text-dim)" />
      </button>
      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} title={t("snippets.variable.edit")} width={340} maxHeight={540}>
        <AskVariableForm initial={variable} submitLabel={t("snippets.variable.update")} onSubmit={(token) => { onReplace(token); setOpen(false); }} />
      </PickerSurface>
    </>
  );
}
