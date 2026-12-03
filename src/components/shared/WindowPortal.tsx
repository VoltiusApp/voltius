import { createPortal } from "react-dom";
import { useState } from "react";
import { useAppLockStore } from "@/stores/appLockStore";
import { useTerminalWindows } from "@/stores/terminalWindowStore";
import { WorkspaceWindowContext, focusedWorkspaceWindow, useWorkspaceWindow, windowScope, useWindowDocument } from "@/stores/workspaceWindowScope";

/** Keep body-level overlays in the same native window as their trigger. */
function WindowPortal({ children, container }: { children: React.ReactNode; container: Element | DocumentFragment }) {
  const doc = useWindowDocument();
  return createPortal(children, container === document.body ? doc.body : container);
}

export function createWindowPortal(children: React.ReactNode, container: Element | DocumentFragment, key?: string | null) {
  return <WindowPortal key={key} container={container}>{children}</WindowPortal>;
}

/** Mount a global prompt once, in its originating window, even if focus changes while typing. */
export function WorkspaceOverlay({ children, windowId }: { children: React.ReactNode; windowId?: string | null }) {
  const local = useWorkspaceWindow();
  const [origin] = useState(() => local?.id ?? focusedWorkspaceWindow()?.id);
  const targetId = windowId === undefined ? origin : windowId;
  const target = useTerminalWindows((s) => s.windows.find((w) => w.id === targetId)?.root);
  const locked = useAppLockStore((s) => s.kind !== null);
  if (locked) return null;
  if (!target || !targetId) return children;
  return createPortal(
    <WorkspaceWindowContext.Provider value={windowScope(targetId) ?? null}>{children}</WorkspaceWindowContext.Provider>,
    target,
  );
}
