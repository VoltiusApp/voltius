import { getCurrentWindow, Window as NativeWindow } from "@tauri-apps/api/window";
import { isTauri } from "@/lib/invoke";
import { windowOf, type WindowScope } from "@/stores/workspaceWindowScope";

export async function nativeWindowOf(scope?: WindowScope | null) {
  return scope ? NativeWindow.getByLabel(`terminal-${scope.id}`) : getCurrentWindow();
}

export async function focusWorkspaceWindow(scope?: WindowScope) {
  const view = windowOf(scope?.document);
  if (isTauri()) {
    try {
      const target = await nativeWindowOf(scope);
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
