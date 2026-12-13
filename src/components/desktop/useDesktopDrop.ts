import { useEffect, useState, type RefObject } from "react";
import { webviewOf } from "@/lib/windowWebview";
import { pickLocalPaths } from "@/services/sftp";
import type { DesktopSession } from "@/services/remoteDesktop";
import { useWindowDocument, useWorkspaceWindow, windowOf } from "@/stores/workspaceWindowScope";
import { pointOnRemote } from "./input";
import type { DropMarker } from "./DesktopDropOverlay";

export interface DropHover { count: number; marker: DropMarker | null }

export function sendLocalFiles(desk: DesktopSession): Promise<void> {
  return pickLocalPaths().then((paths) => desk.offerFiles(paths)).catch(() => {});
}

export function useDesktopDrop(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  areaRef: RefObject<HTMLDivElement | null>,
  desk: DesktopSession,
  enabled: boolean,
  reason: string | undefined,
): DropHover | null {
  const [hover, setHover] = useState<DropHover | null>(null);
  const scope = useWorkspaceWindow();
  const doc = useWindowDocument();

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const dpr = windowOf(doc).devicePixelRatio || 1;
    const locate = (position: { x: number; y: number }) => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const client = { x: position.x / dpr, y: position.y / dpr };
      const remote = pointOnRemote(client.x, client.y, canvas.getBoundingClientRect(), canvas.width, canvas.height);
      return remote && { remote, client };
    };
    const markerAt = (client: { x: number; y: number }): DropMarker | null => {
      const area = areaRef.current;
      if (!area) return null;
      const box = area.getBoundingClientRect();
      return { left: client.x - box.left + area.scrollLeft, top: client.y - box.top + area.scrollTop };
    };
    void (async () => {
      const webview = await webviewOf(scope);
      if (!webview || cancelled) return;
      const off = await webview.onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") {
          const count = payload.type === "enter" ? payload.paths.length : 0;
          const at = locate(payload.position);
          setHover((prev) => ({ count: count || prev?.count || 0, marker: at ? markerAt(at.client) : null }));
        } else if (payload.type === "drop") {
          setHover(null);
          const at = reason || payload.paths.length === 0 ? null : locate(payload.position);
          if (at) void desk.offerFiles(payload.paths, at.remote).catch(() => {});
        } else {
          setHover(null);
        }
      });
      if (cancelled) off();
      else unlisten = off;
    })();
    return () => {
      cancelled = true;
      unlisten?.();
      setHover(null);
    };
  }, [enabled, reason, desk, scope, doc, canvasRef, areaRef]);

  return hover;
}
