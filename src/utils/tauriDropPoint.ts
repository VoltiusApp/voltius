import { windowOf } from "@/stores/workspaceWindowScope";
import { getPlatformSync } from "@/utils/platform";

export interface DropPoint {
  x: number;
  y: number;
}

// Only Windows (WebView2 ScreenToClient) reports physical pixels in onDragDropEvent;
// Linux (GTK3 widget coords) and macOS (AppKit NSView points) already report CSS pixels.
export function tauriDropPoint(
  pos: DropPoint,
  doc: Document = document,
  platform: string | null = null,
): DropPoint {
  const scale = (platform ?? getPlatformSync()) === "windows" ? (windowOf(doc).devicePixelRatio || 1) : 1;
  return { x: pos.x / scale, y: pos.y / scale };
}
