import { useTranslation } from "react-i18next";
import { useDatabaseStore, type DbQueryTab } from "@/stores/databaseStore";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";

export function TabNameEditor({ sessionId, tab, className, onDone }: { sessionId: string; tab: DbQueryTab; className: string; onDone: () => void }) {
  const { t } = useTranslation();
  const updateTab = useDatabaseStore((s) => s.updateTab);
  return (
    <InlineNameEditor
      value={tab.name}
      ariaLabel={t("database.tabs.rename")}
      maxLength={80}
      className={className}
      onCommit={(name) => { updateTab(sessionId, tab.id, { name }); onDone(); }}
      onCancel={onDone}
    />
  );
}
