import { useEffect } from "react";
import type { TFunction } from "i18next";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { buildSessionTabHandlers } from "@/components/layout/TitlebarTab";
import { useSessionStore } from "@/stores/sessionStore";
import { touchLastActiveByHost, useLastActiveByHostStore, windowStateKey } from "@/stores/lastActiveByHostStore";
import { useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import type { TerminalSession } from "@/types";

const EMPTY_HOSTS: Record<string, string> = {};

export function useLastActiveByHost(activeSession: TerminalSession | undefined, sessions: TerminalSession[]): Record<string, string> {
  const scope = useWorkspaceWindow();
  const byHost = useLastActiveByHostStore((s) => s.byWindow[windowStateKey(scope)] ?? EMPTY_HOSTS);

  useEffect(() => {
    touchLastActiveByHost(scope, activeSession, sessions);
  }, [scope, activeSession?.id, sessions]);

  return byHost;
}

interface SessionTabHandlerDeps {
  t: TFunction;
  isRenaming: (kind: "session" | "split", id: string) => boolean;
  handleTabClick: (id: string) => void;
  handleTabClose: (e: React.MouseEvent, id: string) => void;
  startRenameFromLabel: (e: React.MouseEvent, isActive: boolean, target: { kind: "session"; id: string }) => void;
  setRenaming: (target: { kind: "session"; id: string } | null) => void;
  setMenuTarget: (target: { kind: "session"; id: string } | null) => void;
  setMenuExtras: (extras: ContextMenuItem[]) => void;
  openTabMenu: (e: React.MouseEvent) => void;
  endRename: (id: string | undefined) => void;
}

export function useSessionTabHandlers(deps: SessionTabHandlerDeps) {
  return buildSessionTabHandlers({
    t: deps.t,
    isRenaming: (id) => deps.isRenaming("session", id),
    activate: (id) => deps.handleTabClick(id),
    close: (e, id) => deps.handleTabClose(e, id),
    startRenameFromLabel: (e, isActive, id) => deps.startRenameFromLabel(e, isActive, { kind: "session", id }),
    startRename: (id) => deps.setRenaming({ kind: "session", id }),
    openMenu: (e, id, extras) => { deps.setMenuTarget({ kind: "session", id }); deps.setMenuExtras(extras); deps.openTabMenu(e); },
    commitRename: (id, name) => { useSessionStore.getState().renameSession(id, name); deps.endRename(id); },
    cancelRename: (id) => deps.endRename(id),
  });
}
