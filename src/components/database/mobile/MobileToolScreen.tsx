import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import { activeTab, useDatabaseStore, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import { TOOL_VIEWS, toolTabHeading } from "../tools/ToolTabView";

/** The active tool tab, shown full screen; back selects the query tab that was active before it, or a new one. */
export function useToolScreen(sessionId: string, session: DbSessionState | undefined, onTableOpened: () => void) {
  const selectTab = useDatabaseStore((s) => s.selectTab);
  const addTab = useDatabaseStore((s) => s.addTab);
  const current = session && activeTab(session);
  const toolTab = current?.tool ? current : null;
  const activeId = current?.id ?? null;
  const onTool = !!toolTab;
  const onTable = !!current?.table;
  const returnTab = useRef<string | null>(null);
  const wasTool = useRef(false);
  const backing = useRef(false);
  useEffect(() => {
    if (wasTool.current && !onTool && onTable && !backing.current) onTableOpened();
    wasTool.current = onTool;
    backing.current = false;
    if (activeId && !onTool) returnTab.current = activeId;
  }, [activeId, onTool, onTable]);

  const leaveTool = () => {
    const tabs = session?.tabs ?? [];
    const back = tabs.find((x) => x.id === returnTab.current && !x.tool) ?? [...tabs].reverse().find((x) => !x.tool);
    backing.current = true;
    if (back) selectTab(sessionId, back.id);
    else addTab(sessionId);
  };
  return { toolTab, leaveTool };
}

export function MobileToolScreen({ sessionId, session, tab, connection, connected, onBack }: {
  sessionId: string; session: DbSessionState; tab: DbQueryTab; connection: Connection; connected: boolean; onBack: () => void;
}) {
  const { t } = useTranslation();
  useBackInterceptor(true, onBack);
  const heading = toolTabHeading(t, session, tab, connection);
  if (!heading) return null;
  const Body = TOOL_VIEWS[heading.kind];
  return (
    <div data-mobile-db-tool={heading.kind} className="absolute inset-0 z-40 flex flex-col bg-(--t-bg-base)">
      <MobileScreenHeader title={heading.title} subtitle={heading.detail} onBack={onBack} />
      <Body key={tab.id} sessionId={sessionId} session={session} tab={tab} connection={connection} connected={connected} layout="mobile" />
    </div>
  );
}
