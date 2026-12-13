import { openEditorFile } from "@/components/filetransfer/editor/openEditorFile";
import { findSessionPane, useLayoutStore } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { placeSplit } from "@/services/duplicateSession";
import { revealSession } from "@/services/tabActivation";

/** The session the side panel works on: the focused one, or the terminal behind a focused editor pane. */
export const usePanelSessionId = () => useSessionStore((s) => {
  const focused = s.sessions.find((x) => x.id === s.activeSessionId);
  return focused?.type === "editor" ? focused.editorFor ?? null : s.activeSessionId;
});

/** Opens a file from a terminal's SFTP panel in that terminal's editor pane, splitting one off to its right the first time. */
export function openInEditorPane(terminalId: string, file: { sftpId: string | null; path: string; hostLabel: string }): void {
  const pane = useSessionStore.getState().beginEditorPane(terminalId);
  if (!pane) return;
  if (!findSessionPane(useLayoutStore.getState().splitTabs, pane)) placeSplit({ sessionId: terminalId }, pane, "right");
  openEditorFile({ ...file, pane });
  revealSession(pane);
}
