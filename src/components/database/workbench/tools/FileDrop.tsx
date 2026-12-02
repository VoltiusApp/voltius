// Drop zone + file picker for tools that read a local file (import, restore).
import { useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { pickWithFileInput } from "@/services/systemDialog";
import { ToolButton } from "../results/ToolButton";

export function FileDrop({
  accept, hint, formats, busy, onFile, inputTestId,
}: {
  /** Extensions including the dot. */
  accept: readonly string[];
  hint: string;
  formats: string;
  busy?: boolean;
  onFile: (file: File) => void;
  inputTestId?: string;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const dropped = e.dataTransfer.files[0];
        if (dropped) onFile(dropped);
      }}
      className={`flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center transition-colors ${dragging ? "border-(--t-accent) bg-(--t-bg-card-hover)" : "border-(--t-border-hover)"}`}
    >
      <Icon icon={busy ? "lucide:loader-circle" : "lucide:file-up"} width={28} className={`text-(--t-text-dim) ${busy ? "animate-spin" : ""}`} />
      <p className="text-sm text-(--t-text-secondary)">{hint}</p>
      <ToolButton
        icon="lucide:folder-open"
        tone="accent"
        label={t("database.tools.common.chooseFile")} text={t("database.tools.common.chooseFile")}
        disabled={busy}
        onClick={() => input.current && pickWithFileInput(input.current)}
      />
      <p className="text-xs text-(--t-text-dim)">{formats}</p>
      <input
        ref={input}
        type="file"
        hidden
        data-testid={inputTestId}
        accept={accept.join(",")}
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          if (picked) onFile(picked);
        }}
      />
    </div>
  );
}
