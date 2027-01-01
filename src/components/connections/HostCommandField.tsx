import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useRunnableSnippets } from "@/hooks/useAllSnippets";
import { SnippetChooserList } from "@/components/snippets/SnippetChooserList";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { PickerSearch } from "@/components/shared/pickerParts";
import { useAllConnections } from "@/hooks/useAllConnections";
import { targetBlock } from "@/services/snippetTargets";

export interface HostCommandFieldProps {
  slot: "pre" | "post";
  text: string;
  snippetId: string | undefined;
  onChangeText: (v: string) => void;
  onChangeSnippetId: (v: string | undefined) => void;
  vaultId?: string;
  connectionId?: string;
  /** Hide the snippet picker: a global command has no vault of its own. */
  snippetPicker?: boolean;
  /** Show the command without letting it be edited here. */
  readOnly?: boolean;
}

export function HostCommandField({ slot, text, snippetId, onChangeText, onChangeSnippetId, vaultId, connectionId, snippetPicker = true, readOnly = false }: HostCommandFieldProps) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState("");
  const rowRef = useRef<HTMLDivElement>(null);
  const snippets = useRunnableSnippets();
  const connections = useAllConnections();
  const picked = snippetId ? snippets.find((s) => s.id === snippetId) : undefined;
  const placeholder = slot === "pre"
    ? t("connections.common.preCommandPlaceholder")
    : t("connections.common.postCommandPlaceholder");

  const close = () => { setChoosing(false); setSearch(""); };

  if (snippetId) {
    return (
      <div className="flex items-center gap-2 px-2.5 h-8 rounded-lg text-xs bg-(--t-bg-input) border border-(--t-border)">
        <Icon icon="lucide:braces" width={13} className="text-(--t-accent) shrink-0" />
        <span className="flex-1 truncate text-(--t-text-primary)">
          {picked?.name ?? t("connections.common.hostCommand.missingSnippet")}
        </span>
        <button
          type="button"
          title={t("connections.common.hostCommand.useInline")}
          onClick={() => onChangeSnippetId(undefined)}
          className="shrink-0 text-(--t-text-dim) hover:text-(--t-text-primary)"
        >
          <Icon icon="lucide:x" width={13} />
        </button>
      </div>
    );
  }

  const input = (
    <input
      value={text}
      onChange={(e) => onChangeText(e.target.value)}
      placeholder={placeholder}
      disabled={readOnly}
      className="form-input flex-1 px-2.5 h-8 rounded-lg text-xs outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary) disabled:opacity-50"
    />
  );

  // A global command has no vault of its own, so there is no snippet to pick.
  if (!snippetPicker) {
    return <div className="flex items-center gap-1.5">{input}</div>;
  }

  return (
    <>
      <div ref={rowRef} className="flex items-center gap-1.5">
        {input}
        <button
          type="button"
          title={t("connections.common.hostCommand.useSnippet")}
          onClick={() => (choosing ? close() : setChoosing(true))}
          className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg bg-(--t-bg-input) border border-(--t-border) text-(--t-text-dim) hover:text-(--t-text-primary)"
        >
          <Icon icon="lucide:braces" width={13} />
        </button>
      </div>

      <PickerSurface
        open={choosing}
        onClose={close}
        anchorRef={rowRef}
        title={t("connections.common.hostCommand.pickerTitle")}
      >
        <div className="p-1.5 space-y-2">
          <PickerSearch
            value={search}
            onChange={setSearch}
            placeholder={t("connections.common.hostCommand.searchPlaceholder")}
          />
          <div className="max-h-52 overflow-y-auto -mx-1.5">
            <SnippetChooserList
              search={search}
              showRecents={false}
              vaultId={vaultId}
              blockOf={(s) => targetBlock(s, connectionId, connections)}
              onPick={(s) => {
                onChangeText("");
                onChangeSnippetId(s.id);
                close();
              }}
            />
          </div>
        </div>
      </PickerSurface>
    </>
  );
}
