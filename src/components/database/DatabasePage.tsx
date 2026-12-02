// Database page: session strip on top, then either the connection library or
// the workbench of the selected session. Every session's workbench stays
// mounted (hidden) so switching sessions keeps editors and results.
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { registerDatabaseSessionCloser } from "@/services/databaseNav";
import { useUIStore } from "@/stores/uiStore";
import { selectActiveSessionId, useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { ConnectionLibrary } from "./connections/ConnectionLibrary";
import { SessionStrip } from "./workbench/SessionStrip";
import { Workbench } from "./workbench/Workbench";
import { SessionHostProvider, useSessionLifecycle } from "./workbench/sessionHost";
import { CloseConfirmHost, requestCloseSession } from "./workbench/closeGuard";

export default function DatabasePage({ vault }: { vault: string }) {
  const { t } = useTranslation();
  const host = useSessionLifecycle();
  const sessions = useDatabaseWorkbench((s) => s.sessions);
  const selected = useDatabaseWorkbench(selectActiveSessionId) ?? "";
  const setActive = useDatabaseWorkbench((s) => s.setActiveSession);
  const openProfileIds = useDatabaseWorkbench(
    useShallow((s) => s.sessions.flatMap((session) => (session.saved ? [session.saved.id] : []))),
  );
  const pageVisible = useUIStore(
    (s) => s.activeNav === "databases" && !s.homeView && !s.sftpPanelOpen,
  );
  // The title bar lists these sessions too; its close requests take the same confirm path.
  useEffect(() => registerDatabaseSessionCloser((sessionId) => requestCloseSession(sessionId, host)), [host]);

  return (
    <SessionHostProvider value={host}>
      <section
        aria-label={t("database.workbench.page")}
        className="flex flex-col h-full min-h-0 bg-(--t-bg-base) text-(--t-text-primary)"
      >
        {sessions.length > 0 && <SessionStrip libraryShown={!selected} onShowLibrary={() => setActive("")} />}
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
