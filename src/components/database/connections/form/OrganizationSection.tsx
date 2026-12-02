import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChipInput } from "@/components/shared/ChipInput";
import { ColorSwatches } from "@/components/shared/ColorSwatches";
import { FormSection } from "@/components/shared/Panel";
import { TagBadge } from "@/components/shared/TagBadge";
import type { Environment } from "@/lib/database/types";
import { ENVIRONMENT_COLORS, ENVIRONMENTS } from "../engines";
import { MAX_TAG_LENGTH, MAX_TAGS } from "./draft";
import { FieldBlock, SwitchRow, TextField } from "./fields";
import type { SectionProps } from "./types";

function EnvironmentPicker({ value, onChange }: { value: Environment; onChange: (env: Environment) => void }) {
  const { t } = useTranslation();
  const choices: Environment[] = ["", ...ENVIRONMENTS];
  return (
    <div role="radiogroup" aria-label={t("database.connections.organization.environment")} className="flex flex-wrap gap-1">
      {choices.map((env) => {
        const checked = env === value;
        const color = env ? ENVIRONMENT_COLORS[env] : "var(--t-text-dim)";
        return (
          <button
            key={env || "none"}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => onChange(env)}
            className="flex items-center gap-1.5 h-7 px-2 rounded-md border text-xs transition-colors"
            style={{
              borderColor: checked ? color : "var(--t-border)",
              background: checked ? `color-mix(in srgb, ${color} 14%, transparent)` : "transparent",
              color: checked ? "var(--t-text-primary)" : "var(--t-text-secondary)",
            }}
          >
            <span className="size-2 rounded-full" style={{ background: color, opacity: env ? 1 : 0.4 }} />
            {t("database.shared.environments." + (env || "none"))}
          </button>
        );
      })}
    </div>
  );
}

function TagField({ value, known, onChange }: { value: string[]; known: string[]; onChange: (tags: string[]) => void }) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const query = input.trim().toLowerCase();
  const suggestions = known.filter((tag) => !value.includes(tag) && tag.toLowerCase().includes(query)).slice(0, 8);
  const add = (tag: string) => {
    const name = tag.trim().slice(0, MAX_TAG_LENGTH);
    if (name && !value.includes(name) && value.length < MAX_TAGS) onChange([...value, name]);
    setInput("");
  };
  return (
    <div className="flex flex-col gap-1.5">
      <ChipInput
        value={value}
        input={input}
        onInputChange={setInput}
        onAdd={add}
        onRemove={(tag) => onChange(value.filter((x) => x !== tag))}
        renderChip={(tag, children) => (
          <TagBadge key={tag} tag={tag} className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium">
            {children}
          </TagBadge>
        )}
        removeLabel={(tag) => t("database.connections.organization.removeTag", { tag })}
        placeholder={t("database.connections.organization.tagsPlaceholder")}
        ariaLabel={t("database.connections.organization.tags")}
        emptyIcon="lucide:tag"
      />
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label={t("database.connections.organization.tagSuggestions")}>
          {suggestions.map((tag) => (
            <button key={tag} type="button" onClick={() => add(tag)} className="rounded-sm opacity-70 hover:opacity-100">
              <TagBadge tag={tag}>+ {tag}</TagBadge>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function OrganizationSection({
  draft,
  updateMeta,
  folders,
  tags,
}: SectionProps & { folders: string[]; tags: string[] }) {
  const { t } = useTranslation();
  const folderList = useId();
  const meta = draft.meta;
  const sqlite = draft.profile.engine === "sqlite";
  return (
    <FormSection label={t("database.connections.form.sections.organization")}>
      <FieldBlock label={t("database.connections.organization.environment")}>
        <EnvironmentPicker value={meta.environment} onChange={(environment) => updateMeta({ environment })} />
      </FieldBlock>
      <FieldBlock label={t("database.connections.organization.color")} hint={t("database.connections.organization.colorHint")}>
        <ColorSwatches
          value={meta.color}
          onChange={(color) => updateMeta({ color })}
          clearLabel={t("database.connections.organization.clearColor")}
        />
      </FieldBlock>
      <SwitchRow
        label={sqlite ? t("database.connections.organization.readOnlyFile") : t("database.connections.organization.readOnly")}
        hint={t("database.connections.organization.readOnlyHint")}
        checked={meta.readOnly}
        onChange={(readOnly) => updateMeta({ readOnly })}
      />
      <TextField
        label={t("database.connections.organization.folder")}
        value={meta.folder}
        maxLength={256}
        list={folderList}
        placeholder={t("database.connections.organization.folderPlaceholder")}
        onChange={(e) => updateMeta({ folder: e.target.value })}
      />
      <datalist id={folderList}>
        {folders.map((folder) => (
          <option key={folder} value={folder} />
        ))}
      </datalist>
      <FieldBlock label={t("database.connections.organization.tags")}>
        <TagField value={meta.tags} known={tags} onChange={(next) => updateMeta({ tags: next })} />
      </FieldBlock>
    </FormSection>
  );
}
