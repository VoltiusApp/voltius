import { useMemo, useState } from "react";
import { useSessionStore } from "@/stores/sessionStore";
import { useAllConnections } from "@/hooks/useAllConnections";
import { partitionRecentHosts } from "@/utils/recentHosts";
import { sessionMatchesQuery } from "@/utils/sessionLabel";
import { useIsMobile } from "@/utils/platform";
import { getSnippetInjectionTargetIds, waitForConnectedSessionIds } from "@/components/shared/sessionPickerTargets";
import { useLocalShells } from "@/hooks/useLocalShells";
import { refuseWhilePreviewing } from "@/services/previewGuard";
import { isRunnableSession } from "@/utils/sessionType";
import { isRawTerminalProtocol, isSupportedConnectionType, opensOwnPane } from "@/utils/connectionType";
import { surfaceSessions } from "@/services/tabActivation";
import { interactionWindow, runInWindow } from "@/stores/workspaceWindowScope";

export function useSnippetTargetPicker() {
  const sessions = useSessionStore((s) => s.sessions);
  const connections = useAllConnections();
  const [search, setSearch] = useState("");
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set());
  const [selectedConnectionIds, setSelectedConnectionIds] = useState<Set<string>>(new Set());
  const [localShell, setLocalShell] = useState<string | null>(null);
  const shells = useLocalShells();
  const isMobile = useIsMobile();

  const activeSessions = useMemo(
    () => sessions.filter(isRunnableSession),
    [sessions],
  );

  const filteredSessions = useMemo(
    () => !search
      ? activeSessions
      : activeSessions.filter((s) => sessionMatchesQuery(s, search)),
    [activeSessions, search],
  );

  const { recent: recentHosts, hosts: filteredHosts } = useMemo(
    () => partitionRecentHosts(connections.filter((c) => !isRawTerminalProtocol(c) && !opensOwnPane(c) && isSupportedConnectionType(c)), search),
    [connections, search],
  );

  function toggleSession(id: string) {
    setSelectedSessionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleConnection(id: string) {
    setSelectedConnectionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const selectedConnections = useMemo(
    () => connections.filter((c) => selectedConnectionIds.has(c.id)),
    [connections, selectedConnectionIds],
  );

  const totalSelected = selectedSessionIds.size + selectedConnectionIds.size + (localShell !== null ? 1 : 0);

  async function confirm(onResolved: (ids: string[]) => void): Promise<void> {
    if (refuseWhilePreviewing()) return;
    const scope = interactionWindow();
    const sessionIds = [...selectedSessionIds];
    onResolved(sessionIds);

    const connectionSessionIds = selectedConnections.length > 0
      ? await useSessionStore.getState().connectMany(selectedConnections.map((conn) => conn.id)).catch(() => [])
      : [];

    const localSessionId = localShell !== null
      ? runInWindow(scope, () => useSessionStore.getState().beginLocalSession(localShell || undefined))
      : null;

    const newSessionIds = localSessionId
      ? [...connectionSessionIds, localSessionId]
      : connectionSessionIds;

    surfaceSessions(getSnippetInjectionTargetIds(sessionIds, newSessionIds), scope);

    if (newSessionIds.length > 0) {
      void waitForConnectedSessionIds(
        newSessionIds,
        () => useSessionStore.getState().sessions,
        (listener) => useSessionStore.subscribe(listener),
      ).then((ids) => runInWindow(scope, () => onResolved(ids)));
    }
  }

  return {
    search, setSearch, isMobile, shells,
    activeSessions, filteredSessions, recentHosts, filteredHosts,
    hasHosts: recentHosts.length + filteredHosts.length > 0,
    selectedSessionIds, selectedConnectionIds, selectedConnections, localShell, setLocalShell,
    toggleSession, toggleConnection, totalSelected, confirm,
  };
}
