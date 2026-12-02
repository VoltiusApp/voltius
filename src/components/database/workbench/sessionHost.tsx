// Session lifecycle owned by the database page: attaching sessions that just
// opened, closing them, mirroring queue activity into the status dot, and
// disconnecting everything when the page goes away (vault switch, sign-out).
import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import i18n from "@/i18n";
import { disconnect, type DatabaseSession } from "@/lib/database/client";
import type { Environment } from "@/lib/database/types";
import { onBusyChange } from "@/lib/database/sessionQueue";
import { dropCatalog } from "@/stores/databaseCatalogStore";
import { findSession, useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { appToast } from "@/services/appToast";
import { clearUnsaved } from "./table/unsavedRegistry";

export interface SessionMeta {
  environment?: Environment;
  color?: string;
}

export interface SessionHost {
  /** Registers a session that just opened. Disconnects it again when the page is gone. */
  attach: (session: DatabaseSession, meta: SessionMeta) => void;
  /** Disconnects and forgets a session. Callers confirm with the user first. */
  close: (sessionId: string) => Promise<void>;
}

const SessionHostContext = createContext<SessionHost | null>(null);

export const SessionHostProvider = SessionHostContext.Provider;

export function useSessionHost(): SessionHost {
  const host = useContext(SessionHostContext);
  if (!host) throw Error("useSessionHost must be used inside the database page");
  return host;
}

function forget(session: Pick<DatabaseSession, "id">) {
  const live = findSession(session.id);
  for (const tab of live?.tabs ?? []) clearUnsaved(tab.id);
  useDatabaseWorkbench.getState().removeSession(session.id);
  dropCatalog(session.id);
}

/**
 * Mount once per page. Keeps the old page's guarantees: a session that
 * finishes opening after the page unmounted is disconnected right away, and
 * unmounting disconnects every live session.
 */
export function useSessionLifecycle(): SessionHost {
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const stopBusy = onBusyChange((sessionId, busy) => {
      if (!findSession(sessionId)) return;
      useDatabaseWorkbench
        .getState()
        .patchSession(sessionId, { status: busy ? "busy" : "connected" });
    });
    return () => {
      mounted.current = false;
      stopBusy();
      for (const session of useDatabaseWorkbench.getState().sessions) {
        forget(session);
        // The page is gone, so there is nowhere left to report a failed close.
        void disconnect(session).catch(() => undefined);
      }
    };
  }, []);

  return useMemo<SessionHost>(
    () => ({
      attach(session, meta) {
        if (!mounted.current) {
          void disconnect(session).catch(() => undefined);
          return;
        }
        useDatabaseWorkbench.getState().addSession(session, meta);
      },
      async close(sessionId) {
        const session = findSession(sessionId);
        if (!session) return;
        forget(session);
        try {
          await disconnect(session);
        } catch (error) {
          appToast(
            "error",
            i18n.t("database.workbench.session.disconnectFailed", { error: String(error) }),
          );
        }
      },
    }),
    [],
  );
}
