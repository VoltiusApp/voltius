import { useEffect, useState, type RefObject } from "react";
import { webviewOf } from "@/lib/windowWebview";
import { pickLocalPath, pickLocalPaths } from "@/services/sftp";
import { stagePickedFiles } from "@/services/uploads";
import { getPlatformSync, isMobilePlatform } from "@/utils/platform";
import { appToast } from "@/services/appToast";
import { describeError } from "@/services/backendErrors";
import i18n from "@/i18n";
import type { DesktopSession } from "@/services/remoteDesktop";
import { useWindowDocument, useWorkspaceWindow, windowOf } from "@/stores/workspaceWindowScope";
import { pointOnRemote } from "./input";
import type { DropMarker } from "./DesktopDropOverlay";

export interface DropHover { count: number | null; marker: DropMarker | null }

type Picked = { paths: string[]; release?: () => Promise<void> };

const pickFolder = (): Promise<Picked> => pickLocalPath({ directory: true }).then((dir) => ({ paths: dir ? [dir] : [] }));
const pickFiles = (): Promise<Picked> => (isMobilePlatform(getPlatformSync()) ? stagePickedFiles() : pickLocalPaths().then((paths) => ({ paths })));

export function sendLocalFiles(desk: DesktopSession, folder = false): Promise<void> {
  return (folder ? pickFolder() : pickFiles()).then(
    ({ paths, release }) => desk.offerFiles(paths, undefined, release),
    (e) => {
      appToast("error", describeError(e, i18n.t));
    },
  );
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
    const cssPoint = (position: { x: number; y: number }) => {
      const dpr = windowOf(doc).devicePixelRatio || 1;
      return { x: position.x / dpr, y: position.y / dpr };
    };
    const locate = (point: { x: number; y: number }) => {
      const canvas = canvasRef.current;
      return canvas ? pointOnRemote(point.x, point.y, canvas.getBoundingClientRect(), canvas.width, canvas.height) : null;
    };
    const insideArea = (point: { x: number; y: number }) => {
      const box = areaRef.current?.getBoundingClientRect();
      const inside = box && point.x >= box.left && point.x < box.left + box.width && point.y >= box.top && point.y < box.top + box.height;
      return inside ? box : null;
    };
    const hoverAt = (point: { x: number; y: number }, count: number | undefined) => {
      const box = insideArea(point);
      if (!box) {
        setHover(null);
        return;
      }
      const marker = locate(point) && { left: point.x - box.left, top: point.y - box.top };
      setHover((prev) => ({ count: count ?? prev?.count ?? null, marker }));
    };
    void (async () => {
      const webview = await webviewOf(scope);
      if (!webview || cancelled) return;
      const off = await webview.onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") {
          hoverAt(cssPoint(payload.position), "paths" in payload ? payload.paths.length : undefined);
        } else if (payload.type === "drop") {
          setHover(null);
          const point = cssPoint(payload.position);
          const at = reason || payload.paths.length === 0 || !insideArea(point) ? null : locate(point);
          if (at) void desk.offerFiles(payload.paths, at).catch(() => {});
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
