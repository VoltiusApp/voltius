import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { hasStagedEdits, useDatabaseStore, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { getShortcutHint } from "@/stores/shortcutStore";
import { PaneTab, PaneTabStrip } from "@/components/shared/PaneTabStrip";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";
import { queryTabIcon } from "./shared/queryTabIcon";

export function QueryTabStrip({ sessionId, session, onClose }: {
  sessionId: string; session: DbSessionState; onClose: (tab: DbQueryTab) => void;
}) {
  const { t } = useTranslation();
  const selectTab = useDatabaseStore((s) => s.selectTab);
  const addTab = useDatabaseStore((s) => s.addTab);
  const updateTab = useDatabaseStore((s) => s.updateTab);
  const [renaming, setRenaming] = useState<string | null>(null);
  const keys = getShortcutHint("new-tab");

  return (
    <PaneTabStrip
      activeKey={`${session.activeTabId}|${session.tabs.length}`}
      trailing={(
        <button
          type="button"
          data-db-new-tab
          className="shrink-0 flex items-center justify-center px-2.5 transition-colors text-(--t-text-dim) hover:text-(--t-text-primary)"
          title={keys ? t("database.tabs.newTip", { keys }) : t("database.tabs.new")}
          aria-label={t("database.tabs.new")}
          onClick={() => addTab(sessionId)}
        >
          <Icon icon="lucide:plus" width={15} />
        </button>
      )}
    >
      {session.tabs.map((tab) => (
        <PaneTab
          key={tab.id}
          id={tab.id}
          active={tab.id === session.activeTabId}
          icon={queryTabIcon(tab)}
          label={tab.name}
          dot={hasStagedEdits(tab) ? "var(--t-status-warning)" : undefined}
          onSelect={() => selectTab(sessionId, tab.id)}
          onClose={() => onClose(tab)}
          onDoubleClick={() => setRenaming(tab.id)}
        >
          {renaming === tab.id ? (
            <InlineNameEditor
              value={tab.name}
              ariaLabel={t("database.tabs.rename")}
              maxLength={80}
              className="w-28 min-w-0 bg-transparent outline-hidden"
              onCommit={(name) => { updateTab(sessionId, tab.id, { name }); setRenaming(null); }}
              onCancel={() => setRenaming(null)}
            />
          ) : undefined}
        </PaneTab>
      ))}
    </PaneTabStrip>
  );
}
