import { create } from "zustand";
import { useShallow } from "zustand/shallow";
import { useWorkspaceWindow, windowScope } from "./workspaceWindowScope";
import type { TerminalSession } from "@/types";
import type { SavedTerminalWindow, WindowPlacement, WindowView } from "./terminalWindowState";

export interface TerminalWindow extends SavedTerminalWindow {
  root: HTMLElement;
}

interface WindowState {
  windows: TerminalWindow[];
  move: (ids: string[], active: string | null, dest: TerminalWindow | null) => void;
  activate: (windowId: string, sessionId: string) => void;
  setView: (windowId: string, view: WindowView) => void;
  setPlacement: (windowId: string, placement: WindowPlacement) => void;
  forget: (windowId: string) => void;
}

export const useTerminalWindows = create<WindowState>((set) => ({
  windows: [],
  move: (ids, active, dest) => set(({ windows }) => {
    const moved = new Set(ids);
    const next = windows.flatMap((w) => {
      if (w.id === dest?.id) return [{ ...w, sessionIds: [...new Set([...w.sessionIds, ...ids])], activeSessionId: active }];
      if (!w.sessionIds.some((id) => moved.has(id))) return [w];
      const sessionIds = w.sessionIds.filter((id) => !moved.has(id));
      return [{ ...w, sessionIds, activeSessionId: w.activeSessionId && moved.has(w.activeSessionId) ? sessionIds[0] ?? null : w.activeSessionId }];
    });
    if (dest && !next.some((w) => w.id === dest.id)) next.push({ ...dest, sessionIds: ids, activeSessionId: active });
    return { windows: next };
  }),
  activate: (windowId, sessionId) => set(({ windows }) => ({
    windows: windows.map((w) => w.id === windowId && w.sessionIds.includes(sessionId) ? { ...w, activeSessionId: sessionId } : w),
  })),
  setView: (windowId, view) => set(({ windows }) => ({ windows: windows.map((w) => w.id === windowId ? { ...w, view } : w) })),
  setPlacement: (windowId, placement) => set(({ windows }) => ({
    windows: windows.map((w) => w.id === windowId ? { ...w, placement } : w),
  })),
  forget: (windowId) => set(({ windows }) => ({ windows: windows.filter((w) => w.id !== windowId) })),
}));

export function ownerOfSession(id: string) {
  return useTerminalWindows.getState().windows.find((w) => w.sessionIds.includes(id));
}

export function sessionWindowScope(id: string) {
  const owner = ownerOfSession(id);
  return owner && windowScope(owner.id);
}

export function useWindowSessions(sessions: TerminalSession[]) {
  const scope = useWorkspaceWindow();
  const detached = useTerminalWindows(useShallow((s) => scope ? [] : s.windows.flatMap((w) => w.sessionIds)));
  if (!detached.length) return sessions;
  const ids = new Set(detached);
  return sessions.filter((s) => !ids.has(s.id));
}
