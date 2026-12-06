import { focusWorkspaceWindow, nativeWindowOf } from "@/services/focusWorkspaceWindow";
import { bindWindowDragRegions } from "@/services/windowDragRegion";
import { useInputUndo } from "@/hooks/useInputUndo";
import { useKeyboard } from "@/hooks/useKeyboard";
import { memo, useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { DesktopWindow } from "./DesktopShell";
import { watchTerminalWindows } from "@/services/terminalWindows";
import { useTerminalWindows } from "@/stores/terminalWindowStore";
import { WorkspaceWindowContext, windowScope, type WindowScope } from "@/stores/workspaceWindowScope";
import { useAppLockStore } from "@/stores/appLockStore";
import { useSessionStore } from "@/stores/sessionStore";
import { sessionLabel } from "@/utils/sessionLabel";
import { WorkspaceDialogs } from "./WorkspaceDialogs";

const SecondaryWindow = memo(function SecondaryWindow({ scope }: { scope: WindowScope }) {
  useKeyboard();
  useInputUndo();
  const { t } = useTranslation();
  const locked = useAppLockStore((s) => s.kind !== null);
  const title = useSessionStore((s) => s.sessions.find((session) => session.id === s.activeSessionId));
  useEffect(() => {
    scope.document.title = !locked && title ? `${sessionLabel(title)} — Voltius` : "Voltius";
  }, [scope, title, locked]);
  useEffect(() => {
    const activity = () => window.dispatchEvent(new Event("voltius:terminal-window-activity"));
    const events = ["pointerdown", "keydown", "mousemove"];
    for (const event of events) scope.document.addEventListener(event, activity, { passive: true });
    return () => { for (const event of events) scope.document.removeEventListener(event, activity); };
  }, [scope]);
  useEffect(() => bindWindowDragRegions(scope.document, () => nativeWindowOf(scope)), [scope]);
  if (locked) return <div className="grid h-full place-items-center bg-(--t-bg-base)">
    <button type="button" className="btn btn-primary h-9 px-4 rounded-lg text-sm flex items-center gap-2" onClick={() => void focusWorkspaceWindow()}>
      <Icon icon="lucide:lock" width={15} />{t("layout.terminalWindows.unlockMain")}
    </button>
  </div>;
  return <div className="chrome-frame h-full w-full flex flex-col overflow-hidden"><DesktopWindow /><WorkspaceDialogs /></div>;
});

export function TerminalWindowHost() {
  const windows = useTerminalWindows((s) => s.windows);
  useEffect(() => watchTerminalWindows(), []);
  return windows.map(({ id, root }) => {
    const scope = windowScope(id);
    return scope && createPortal(<WorkspaceWindowContext.Provider value={scope}>
      <SecondaryWindow scope={scope} />
    </WorkspaceWindowContext.Provider>, root, id);
  });
}
