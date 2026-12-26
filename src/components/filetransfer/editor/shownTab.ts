import { activeTabOf, useEditorStore, type EditorTab } from "@/stores/editorStore";
import { useSessionStore } from "@/stores/sessionStore";
import { interactionWindow } from "@/stores/workspaceWindowScope";
import { isNavPageVisible } from "@/utils/navPageVisible";

function focusedEditorPane(): string | null {
  const { sessions, activeSessionId } = useSessionStore.getState();
  const focused = sessions.find((s) => s.id === activeSessionId);
  return focused?.type === "editor" && isNavPageVisible("terminal", interactionWindow() ?? null) ? focused.id : null;
}

/** Every mounted editor hears the save key; only the tab in front of the user takes it. */
export function isShownTab(tab: Pick<EditorTab, "id" | "pane">): boolean {
  return activeTabOf(useEditorStore.getState(), tab.pane) === tab.id && focusedEditorPane() === (tab.pane ?? null);
}
