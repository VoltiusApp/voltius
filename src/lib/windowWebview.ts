import { getCurrentWebview, Webview } from "@tauri-apps/api/webview";
import type { WindowScope } from "@/stores/workspaceWindowScope";

export async function webviewOf(scope: WindowScope | null | undefined): Promise<Webview | null> {
  return scope ? Webview.getByLabel(`terminal-${scope.id}`) : getCurrentWebview();
}
