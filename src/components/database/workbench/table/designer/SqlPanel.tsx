// Live SQL preview beside the table designer.
import { useTranslation } from "react-i18next";
import { ToolButton } from "../../results/ToolButton";
import { sqlPreviewText } from "../../ConfirmSqlModal";
import { copyText } from "../tableSupport";
import { SectionHeader } from "../TableUi";

export function SqlPanel({ statements, error }: { statements: readonly string[]; error: string | null }) {
  const { t } = useTranslation();
  const text = statements.length ? sqlPreviewText(statements) : "";
  return (
    <aside aria-label={t("database.table.sqlPreviewLabel")} className="flex flex-col w-[min(40%,30rem)] min-w-[16rem] border-l border-(--t-border) bg-(--t-bg-base)">
      <SectionHeader
        title={t("database.table.sqlPreview", { count: statements.length })}
        icon="lucide:file-code-2"
        actions={<ToolButton icon="lucide:copy" label={t("database.shared.copy")} disabled={!text} onClick={() => void copyText(text)} />}
      />
      {error ? (
        <p role="alert" className="p-3 text-xs text-(--t-status-error) whitespace-pre-wrap">{error}</p>
      ) : text ? (
        <pre className="flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed text-(--t-text-primary) whitespace-pre-wrap select-text">{text}</pre>
      ) : (
        <p className="p-3 text-xs text-(--t-text-dim)">{t("database.table.design.noChanges")}</p>
      )}
    </aside>
  );
}
