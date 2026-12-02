import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { FormSection } from "@/components/shared/Panel";
import { Hint, SwitchRow } from "./fields";
import type { SectionProps } from "./types";

export function SqliteSection({ draft, editing, update }: SectionProps) {
  const { t } = useTranslation();
  const file = editing?.sqliteFile;
  return (
    <FormSection label={t("database.connections.form.sections.file")}>
      {file ? (
        <>
          <div className="flex items-center gap-2 min-w-0">
            <Icon icon="lucide:file" width={14} className="shrink-0 text-(--t-text-dim)" />
            <span title={file} className="truncate font-mono text-xs text-(--t-text-secondary)">
              {file}
            </span>
          </div>
          <SwitchRow
            label={t("database.connections.sqlite.chooseAnother")}
            checked={draft.pickFile}
            onChange={(pickFile) => update({ pickFile })}
          />
        </>
      ) : (
        <Hint>{t("database.connections.sqlite.pickOnSave")}</Hint>
      )}
    </FormSection>
  );
}
