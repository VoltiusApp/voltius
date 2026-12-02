// Open database sessions as title bar tabs, after the terminal tabs. A click
// shows the session on the database page; closing goes through that page, so
// an open transaction or unsaved edits are confirmed before disconnecting.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import { EngineLogo } from "@/components/database/connections/badges";
import { environmentColor } from "@/components/database/connections/engines";
import {
  SessionMarks,
  sessionDatabaseLabel,
  sessionMenuItems,
  sessionTooltip,
} from "@/components/database/workbench/sessionPresentation";
import { openDatabaseSession, requestDatabaseSessionClose } from "@/services/databaseNav";
import { useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { TitlebarTab } from "./TitlebarTab";

const MIDDLE_BUTTON = 1;

export function databaseTitlebarKey(sessionId: string): string {
  return `database:${sessionId}`;
}

/** Engine logo with the environment color underneath, like the session strip's accent. */
function DatabaseTabIcon({ session }: { session: WorkbenchSession }) {
  const color = environmentColor(session.environment, session.color);
  return (
    <span className="relative inline-flex shrink-0">
      <EngineLogo engine={session.engine} size={24} />
      {color && (
        <span
          aria-hidden
          className="absolute left-1 right-1 -bottom-1 h-[2px] rounded-full"
          style={{ background: color }}
        />
      )}
    </span>
  );
}

export function DatabaseTitlebarTabs({ activeSessionId }: { activeSessionId: string | null }) {
  const { t } = useTranslation();
  const sessions = useDatabaseWorkbench((s) => s.sessions);
  const menu = useContextMenu();
  const [menuSession, setMenuSession] = useState<string | null>(null);

  return (
    <>
      {sessions.map((session) => {
        const database = sessionDatabaseLabel(session);
        const label = database ? `${session.name} · ${database}` : session.name;
        return (
          <TitlebarTab
            key={session.id}
            itemKey={databaseTitlebarKey(session.id)}
            active={session.id === activeSessionId}
            icon={<DatabaseTabIcon session={session} />}
            label={label}
            title={sessionTooltip(session, t)}
            trailing={<SessionMarks session={session} />}
            onClick={() => openDatabaseSession(session.id)}
            onClose={() => requestDatabaseSessionClose(session.id)}
            onContextMenu={(e) => {
              setMenuSession(session.id);
              menu.open(e);
            }}
            onPointerDown={(e) => {
              if (e.button !== MIDDLE_BUTTON) return;
              e.preventDefault();
              requestDatabaseSessionClose(session.id);
            }}
            closeTitle={t("database.workbench.session.close", { name: session.name })}
          />
        );
      })}
      {menu.pos && menuSession && (
        <ContextMenu
          pos={menu.pos}
          onClose={menu.close}
          items={sessionMenuItems(t, sessions, menuSession, requestDatabaseSessionClose)}
        />
      )}
    </>
  );
}
