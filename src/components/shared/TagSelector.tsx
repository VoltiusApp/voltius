import { useMemo, useRef, useState } from "react";
import { VaultBadge } from "@/components/shared/VaultBadge";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useAllConnections } from "@/hooks/useAllConnections";
import { TagBadge } from "@/components/shared/TagBadge";
import { getTagColorStyle } from "@/utils/tagColors";
import { ChipInput } from "./ChipInput";
import { PickerSearch } from "./pickerParts";
import { PickerSurface } from "./PickerSurface";
import { compareStrings } from "@/utils/localeFormat";
import { searchMatcher } from "@/utils/search";
import { useIsMobile } from "@/utils/platform";

/** `key` tells apart the same tag in two vaults. */
export interface TagOption {
  key: string;
  tag: string;
  /** Shown next to the tag when set. */
  vault?: { id: string; name: string };
}

interface Props {
  value: string[];
  onChange: (tags: string[]) => void;
  vaultId?: string;
}

const plain = (tag: string): TagOption => ({ key: tag, tag });

export default function TagSelector({ value, onChange, vaultId }: Props) {
  const connections = useAllConnections();
  const options = useMemo(() => {
    const scoped = vaultId ? connections.filter((c) => c.vault_id === vaultId) : connections;
    return [...new Set(scoped.flatMap((c) => c.tags))].sort(compareStrings).map(plain);
  }, [connections, vaultId]);

  const add = (tag: string) => { if (!value.includes(tag)) onChange([...value, tag]); };
  return (
    <TagPicker
      value={value.map(plain)}
      options={options}
      onAdd={(option) => add(option.tag)}
      onRemove={(option) => onChange(value.filter((tag) => tag !== option.tag))}
      onCreate={add}
    />
  );
}

export function TagPicker({ value, options, onAdd, onRemove, onCreate }: {
  value: TagOption[];
  options: TagOption[];
  onAdd: (option: TagOption) => void;
  onRemove: (option: TagOption) => void;
  /** Adds a tag no option has. Without it, Enter picks the first match. */
  onCreate?: (tag: string) => void;
}) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const chosen = useMemo(() => new Map(value.map((option) => [option.key, option])), [value]);

  const query = input.trim().toLowerCase();
  const suggestions = useMemo(() => {
    const matchers = query.split(/\s+/).map(searchMatcher);
    return options.filter((option) => !chosen.has(option.key) && matchers.every((match) => match(option.tag, option.vault?.name)));
  }, [options, chosen, query]);

  const canCreate = !!onCreate && query.length > 0 && !value.some((o) => o.tag === input.trim()) && !options.some((o) => o.tag.toLowerCase() === query);

  const pick = (option: TagOption) => {
    onAdd(option);
    setInput("");
  };

  const create = (text: string) => {
    if (onCreate) {
      onCreate(text);
      setInput("");
    } else if (suggestions[0]) pick(suggestions[0]);
  };

  const close = () => {
    setOpen(false);
    setInput("");
  };

  // On a phone the sheet covers the field.
  const searchInSheet = useIsMobile() && !onCreate;
  const showDropdown = open && (suggestions.length > 0 || canCreate || searchInSheet);

  return (
    <div ref={containerRef}>
      <ChipInput
        value={value.map((option) => option.key)}
        input={input}
        onInputChange={(text) => {
          setInput(text);
          setOpen(true);
        }}
        onAdd={create}
        onRemove={(key) => onRemove(chosen.get(key)!)}
        renderChip={(key, children) => (
          <TagBadge key={key} tag={chosen.get(key)!.tag} className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium">
            {children}
          </TagBadge>
        )}
        itemLabel={(key) => <TagLabel option={chosen.get(key)!} />}
        removeLabel={(key) => t("shared.tagSelector.removeTag", { tag: chosen.get(key)!.tag })}
        placeholder={t("shared.tagSelector.placeholder")}
        emptyIcon="lucide:tag"
        onFocus={() => setOpen(true)}
        onEscape={close}
      />

      <PickerSurface open={showDropdown} onClose={close} anchorRef={containerRef} title={t("common.entity.tags")}>
        {searchInSheet && (
          <div className="p-1.5 mb-1">
            <PickerSearch value={input} onChange={setInput} placeholder={t("shared.tagSelector.placeholder")} />
          </div>
        )}
        {canCreate && (
          <button
            type="button"
            onMouseDown={(e) => { e.preventDefault(); create(input.trim()); }}
            className="w-full shrink-0 flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-colors"
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-card-hover)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
          >
            <span
              className="w-4 h-4 rounded-sm flex items-center justify-center shrink-0"
              style={getTagColorStyle(input.trim())}
            >
              <Icon icon="lucide:plus" width={9} />
            </span>
            <span className="text-(--t-text-dim)">{t("common.action.create")}</span>
            <span
              className="px-1.5 py-0.5 rounded-sm text-2xs font-medium border"
              style={getTagColorStyle(input.trim())}
            >
              {input.trim()}
            </span>
          </button>
        )}

        {canCreate && suggestions.length > 0 && (
          <div className="my-1 border-t border-t-(--t-bg-card-hover)" />
        )}

        {suggestions.map((option) => (
          <button
            key={option.key}
            type="button"
            onMouseDown={(e) => { e.preventDefault(); pick(option); }}
            className="w-full shrink-0 flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-colors"
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-card-hover)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
          >
            <span
              className="w-4 h-4 rounded-sm shrink-0 border"
              style={getTagColorStyle(option.tag)}
            />
            <span className="flex-1 min-w-0 truncate text-left text-(--t-text-primary)">{option.tag}</span>
            {option.vault && <VaultBadge vaultId={option.vault.id} />}
          </button>
        ))}
      </PickerSurface>
    </div>
  );
}

function TagLabel({ option }: { option: TagOption }) {
  return (
    <>
      {option.tag}
      {option.vault && <VaultBadge vaultId={option.vault.id} />}
    </>
  );
}
