import { getCurrentWindow, Window as NativeWindow } from "@tauri-apps/api/window";
import { isTauri } from "@/lib/invoke";
import type { WindowScope } from "@/stores/workspaceWindowScope";

export async function focusWorkspaceWindow(scope?: WindowScope) {
  const view = scope?.document.defaultView ?? window;
  if (isTauri()) {
    try {
      const target = scope ? await NativeWindow.getByLabel(`terminal-${scope.id}`) : getCurrentWindow();
      if (target) {
        await target.unminimize();
        await target.setFocus();
        return;
      }
    } catch {
      // The target may have closed while its native handle was being resolved.
    }
  }
  view.focus();
}
