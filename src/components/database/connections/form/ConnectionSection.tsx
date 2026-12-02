import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { FormSection } from "@/components/shared/Panel";
import { FormSelect } from "@/components/shared/FormSelect";
import type { DatabaseEngine } from "@/lib/database/types";
import { EngineLogo } from "../badges";
import { ENGINES } from "../engines";
import { applyParsed, withEngine } from "./draft";
import { FieldBlock, TextField } from "./fields";
import { ImportRow } from "./ImportRow";
import type { SectionProps } from "./types";

function EnginePicker({ value, onChange }: { value: DatabaseEngine; onChange: (engine: DatabaseEngine) => void }) {
  const { t } = useTranslation();
  const move = (step: number) => {
    const next = ENGINES[(ENGINES.indexOf(value) + step + ENGINES.length) % ENGINES.length];
    onChange(next);
  };
  return (
    <div
      role="radiogroup"
      aria-label={t("database.connections.form.engine")}
      className="grid grid-cols-5 gap-1"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") move(1);
        else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(-1);
        else return;
        e.preventDefault();
      }}
    >
      {ENGINES.map((engine) => {
        const checked = engine === value;
        const label = t("database.shared.engines." + engine);
        return (
          <button
            key={engine}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={label}
            title={label}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(engine)}
            className={`flex flex-col items-center gap-1 py-1.5 rounded-lg border text-[10px] font-medium transition-colors ${
              checked
                ? "border-(--t-accent) bg-[color-mix(in_srgb,var(--t-accent)_10%,transparent)] text-(--t-text-primary)"
                : "border-(--t-border) text-(--t-text-dim) hover:border-(--t-border-hover) hover:text-(--t-text-secondary)"
            }`}
          >
            <EngineLogo engine={engine} size={22} />
            <span className="truncate max-w-full px-0.5">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ConnectionSection({
  draft,
  editing,
  update,
  onError,
  vaultOptions,
  urlRef,
  nameRef,
  openPgpass,
}: SectionProps & {
  vaultOptions: { value: string; label: string }[];
  urlRef: RefObject<HTMLInputElement | null>;
  nameRef: RefObject<HTMLInputElement | null>;
  openPgpass?: boolean;
}) {
  const { t } = useTranslation();
  const sqlite = draft.profile.engine === "sqlite";
  return (
    <FormSection label={t("database.connections.form.sections.connection")}>
      <TextField
        ref={nameRef}
        label={t("database.connections.form.name")}
        value={draft.name}
        maxLength={256}
        placeholder={t("database.connections.form.namePlaceholder")}
        onChange={(e) => update({ name: e.target.value })}
      />
      {vaultOptions.length > 1 && (
        <FieldBlock label={t("database.connections.form.vault")}>
          <FormSelect
            value={draft.scope}
            options={vaultOptions}
            disabled={!!editing}
            ariaLabel={t("database.connections.form.vault")}
            onChange={(scope) => update({ scope, identity: "" })}
          />
        </FieldBlock>
      )}
      <FieldBlock label={t("database.connections.form.engine")}>
        <EnginePicker value={draft.profile.engine} onChange={(engine) => update(withEngine(draft, engine, !editing))} />
      </FieldBlock>
      {!sqlite && (
        <FieldBlock label={t("database.connections.import.title")}>
          <ImportRow
            urlRef={urlRef}
            openPgpass={openPgpass}
            onError={onError}
            onApply={(parsed) => update(applyParsed(draft, parsed))}
          />
        </FieldBlock>
      )}
    </FormSection>
  );
}
