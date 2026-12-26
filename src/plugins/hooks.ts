import { useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { useTerminalWindows } from "@/stores/terminalWindowStore";
import { useCallback, useEffect, useState } from "react";
import type { PluginAPI, PluginSession } from "@/plugins/api";

/** Re-renders the caller whenever the host's active locale changes, so `t()`
 *  calls made during that render resolve against the new locale. */
export function useT(api: PluginAPI): PluginAPI["i18n"]["t"] {
  const [, setLocale] = useState(() => api.i18n.getLocale());
  useEffect(() => api.i18n.onLocaleChange(setLocale), [api]);
  return api.i18n.t;
}

/** The session backing this window's active terminal tab, projected through the plugin API.
 *  `api` is nullable because a panel registered as a bare component reads it
 *  from its plugin's runtime singleton, which is empty until register(). */
export function useActiveSession(api: PluginAPI | null): PluginSession | null {
  const scope = useWorkspaceWindow();
  const current = useCallback(() => {
    if (!scope) return api?.sessions.getActive() ?? null;
    const activeSessionId = useTerminalWindows.getState().windows.find((w) => w.id === scope.id)?.activeSessionId;
    return api?.sessions.list().find((s) => s.id === activeSessionId) ?? null;
  }, [api, scope]);
  const [session, setSession] = useState<PluginSession | null>(current);

  useEffect(() => {
    if (!api) return;
    setSession(current());
    const offActivated = scope
      ? useTerminalWindows.subscribe((state, prev) => {
          const activeId = (s: typeof state) => s.windows.find((w) => w.id === scope.id)?.activeSessionId;
          if (activeId(state) !== activeId(prev)) setSession(current());
        })
      : api.sessions.onActivated((s) => setSession(s));
    const offConnected = api.sessions.onConnected((s) => {
      setSession((cur) => (cur && cur.id === s.id ? s : cur));
    });
    const offDisconnected = api.sessions.onDisconnected((s) => {
      setSession((cur) => (cur && cur.id === s.id ? { ...s, status: "disconnected" } : cur));
    });

    return () => {
      offActivated();
      offConnected();
      offDisconnected();
    };
  }, [api, scope, current]);

  return session;
}

/** Live session lookup by id (not necessarily the active one) — the mobile
 *  screen is pushed for a specific session, not always the foreground tab. */
export function useSessionById(api: PluginAPI, sessionId: string): PluginSession | null {
  const [session, setSession] = useState<PluginSession | null>(
    () => api.sessions.list().find((s) => s.id === sessionId) ?? null,
  );

  useEffect(() => {
    setSession(api.sessions.list().find((s) => s.id === sessionId) ?? null);

    const offConnected = api.sessions.onConnected((s) => {
      if (s.id === sessionId) setSession(s);
    });
    const offDisconnected = api.sessions.onDisconnected((s) => {
      if (s.id === sessionId) setSession({ ...s, status: "disconnected" });
    });

    return () => {
      offConnected();
      offDisconnected();
    };
  }, [api, sessionId]);

  return session;
}
