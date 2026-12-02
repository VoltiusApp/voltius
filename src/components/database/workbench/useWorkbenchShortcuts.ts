// Shell shortcuts of the visible workbench (palette, tabs, explorer, overview).
// Listens in the capture phase so the workbench meaning of Ctrl+K/T/W/Tab/B
// wins over the app-wide bindings while the database page is in front, and
// stays out of the way of open dialogs and the app's own overlays.
import { useEffect, useRef } from "react";
import { useUIStore } from "@/stores/uiStore";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { matchWorkbenchShortcut, type WorkbenchShortcut } from "./shortcuts";
import { closeActiveTab, cycleTab, openQueryTab, toggleExplorer } from "./tabActions";

/** Dialogs of the shell itself mark which shortcut may still reach them. */
export const OVERLAY_ATTRIBUTE = "data-db-overlay";

function isEditable(target: Element | null): boolean {
  if (!target) return false;
  if (target.closest(".cm-editor")) return true;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (target as HTMLElement).isContentEditable
  );
}

function blocked(id: WorkbenchShortcut, target: Element | null): boolean {
  const ui = useUIStore.getState();
  if (ui.omniOpen || ui.settingsOpen) return true;
  const dialog = target?.closest('[role="dialog"]');
  if (dialog && dialog.getAttribute(OVERLAY_ATTRIBUTE) !== id) return true;
  return id === "shortcuts" && !dialog && isEditable(target);
}

function run(sessionId: string, id: WorkbenchShortcut, toggleShortcuts: () => void) {
  const store = useDatabaseWorkbench.getState();
  switch (id) {
    case "palette":
      return store.setPaletteOpen(!store.paletteOpen);
    case "new-query":
      return void openQueryTab(sessionId);
    case "close-tab":
      return closeActiveTab(sessionId);
    case "next-tab":
      return cycleTab(sessionId, 1);
    case "prev-tab":
      return cycleTab(sessionId, -1);
    case "toggle-explorer":
      return toggleExplorer(sessionId);
    case "shortcuts":
      return toggleShortcuts();
  }
}

export function useWorkbenchShortcuts(
  sessionId: string,
  active: boolean,
  toggleShortcuts: () => void,
): void {
  const toggle = useRef(toggleShortcuts);
  useEffect(() => {
    toggle.current = toggleShortcuts;
  }, [toggleShortcuts]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const id = matchWorkbenchShortcut(e);
      if (!id) return;
      const target = e.target instanceof Element ? e.target : null;
      if (blocked(id, target)) return;
      e.preventDefault();
      e.stopPropagation();
      run(sessionId, id, () => toggle.current());
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, sessionId]);
}
