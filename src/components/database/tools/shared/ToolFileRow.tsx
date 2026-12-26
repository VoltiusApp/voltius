import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import { readingFile, type FileToolState } from "@/stores/databaseToolRun";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { SMALL_BUTTON } from "./ToolFrame";
import { reasonTitle } from "@/components/shared/greyed";

export function ToolFileRow({ state, details, busy, onChoose }: {
  state: FileToolState; details: string | null; busy: string | undefined; onChoose: () => void;
}) {
  const { t } = useTranslation();
  const { file, phase, error } = state;
  const reading = readingFile(phase);
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <Icon icon="lucide:file-text" width={16} className="shrink-0 text-(--t-text-dim)" />
      <div className="flex-1 min-w-0">
        <span className={`block truncate text-sm ${file ? "text-(--t-text-primary)" : "text-(--t-text-dim)"}`} title={file?.name}>
          {file?.name ?? t("database.tools.file.none")}
        </span>
        {reading && <span className="block text-xs text-(--t-text-dim)">{t("database.tools.file.reading")}</span>}
        {!reading && details && <span className="block truncate text-xs tabular-nums text-(--t-text-dim)">{details}</span>}
        {phase !== "failed" && error && <span role="alert" className="block text-xs wrap-break-word text-(--t-status-error)">{describeError(error, t)}</span>}
      </div>
      <ToolbarButton
        icon="lucide:folder-open"
        iconSize={14}
        className={SMALL_BUTTON}
        label={t(file ? "database.tools.file.chooseAnother" : "database.tools.file.choose")}
        aria-disabled={!!busy || undefined}
        {...reasonTitle(busy)}
        onClick={() => { if (!busy) onChoose(); }}
      />
    </div>
  );
}
