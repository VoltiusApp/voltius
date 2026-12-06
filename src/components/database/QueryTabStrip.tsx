import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { hasStagedEdits, useDatabaseStore, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { isDesignDirty, useDatabaseDesignStore } from "@/stores/databaseDesignStore";
import { getShortcutHint } from "@/stores/shortcutStore";
import { PaneTab, PaneTabStrip } from "@/components/shared/PaneTabStrip";
import { TabNameEditor } from "./shared/TabNameEditor";
import { queryTabIcon, queryTabIconClass } from "./shared/queryTabIcon";
import { databaseEntries } from "./shared/databaseEntries";

export function QueryTabStrip({ sessionId, session, onClose }: {
  sessionId: string; session: DbSessionState; onClose: (tab: DbQueryTab) => void;
}) {
  const { t } = useTranslation();
  const selectTab = useDatabaseStore((s) => s.selectTab);
  const addTab = useDatabaseStore((s) => s.addTab);
  const designs = useDatabaseDesignStore((s) => s.designs);
  const [renaming, setRenaming] = useState<string | null>(null);
  const keys = getShortcutHint("new-tab");
  const severalDatabases = databaseEntries(session.engine, session.databases) !== null;
  const tip = (tab: DbQueryTab) => {
    const database = tab.database ?? session.databases?.default;
    return database && (severalDatabases || tab.database !== null) ? t("database.tabs.onDatabase", { name: tab.name, database }) : undefined;
  };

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
          iconClassName={queryTabIconClass(tab, "opacity-80")}
          label={tab.name}
          title={tip(tab)}
          dot={hasStagedEdits(tab) || isDesignDirty(designs[tab.id]) ? "var(--t-status-warning)" : undefined}
          onSelect={() => selectTab(sessionId, tab.id)}
          onClose={() => onClose(tab)}
          onDoubleClick={() => setRenaming(tab.id)}
        >
          {renaming === tab.id ? (
            <TabNameEditor sessionId={sessionId} tab={tab} className="py-0.5 min-w-20 max-w-40 [field-sizing:content]" onDone={() => setRenaming(null)} />
          ) : undefined}
        </PaneTab>
      ))}
    </PaneTabStrip>
  );
}
