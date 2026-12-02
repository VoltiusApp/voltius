// Database page: session strip on top, then either the connection library or
// the workbench of the selected session. Every session's workbench stays
// mounted (hidden) so switching sessions keeps editors and results.
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useUIStore } from "@/stores/uiStore";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { ConnectionLibrary } from "./connections/ConnectionLibrary";
import { SessionStrip } from "./workbench/SessionStrip";
import { Workbench } from "./workbench/Workbench";
import { SessionHostProvider, useSessionLifecycle } from "./workbench/sessionHost";
import { CloseConfirmHost, requestCloseSession } from "./workbench/closeGuard";

export default function DatabasePage({ vault }: { vault: string }) {
  const { t } = useTranslation();
  const host = useSessionLifecycle();
  const sessions = useDatabaseWorkbench((s) => s.sessions);
  const activeId = useDatabaseWorkbench((s) => s.activeSessionId);
  const setActive = useDatabaseWorkbench((s) => s.setActiveSession);
  const openProfileIds = useDatabaseWorkbench(
    useShallow((s) => s.sessions.flatMap((session) => (session.saved ? [session.saved.id] : []))),
  );
  const pageVisible = useUIStore(
    (s) => s.activeNav === "databases" && !s.homeView && !s.sftpPanelOpen,
  );
  const selected = sessions.some((s) => s.id === activeId) ? activeId : "";

  return (
    <SessionHostProvider value={host}>
      <section
        aria-label={t("database.workbench.page")}
        className="flex flex-col h-full min-h-0 bg-(--t-bg-base) text-(--t-text-primary)"
      >
        {sessions.length > 0 && (
          <SessionStrip
            sessions={sessions}
            activeId={selected}
            onSelect={setActive}
            onClose={(sessionId) => requestCloseSession(sessionId, host)}
          />
        )}
        <div className="relative flex-1 min-h-0">
          {!selected && (
            <div className="absolute inset-0 flex flex-col min-h-0 overflow-auto">
              <ConnectionLibrary
                vault={vault}
                onOpened={host.attach}
                openProfileIds={openProfileIds}
              />
            </div>
          )}
          {sessions.map((session) => (
            <div
              key={session.id}
              hidden={session.id !== selected}
              className="absolute inset-0 flex flex-col min-h-0"
            >
              <Workbench session={session} active={pageVisible && session.id === selected} />
            </div>
          ))}
        </div>
      </section>
      <CloseConfirmHost />
    </SessionHostProvider>
  );
}
