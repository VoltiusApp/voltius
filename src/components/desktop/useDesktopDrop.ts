import { useEffect, useState, type RefObject } from "react";
import { webviewOf } from "@/lib/windowWebview";
import { pickLocalPath, pickLocalPaths } from "@/services/sftp";
import { uploadPick } from "@/services/uploads";
import { getPlatformSync, isMobilePlatform } from "@/utils/platform";
import { tauriDropPoint } from "@/utils/tauriDropPoint";
import { appToast } from "@/services/appToast";
import { describeError } from "@/services/backendErrors";
import i18n from "@/i18n";
import type { DesktopSession } from "@/services/remoteDesktop";
import { useWindowDocument, useWorkspaceWindow, windowOf } from "@/stores/workspaceWindowScope";
import { droppedFiles, listenFileDrag } from "@/components/shared/webviewFileDrop";
import { pointOnRemote } from "./input";
import type { DropMarker } from "./DesktopDropOverlay";

export interface DropHover { count: number | null; marker: DropMarker | null }

export type DesktopDropSource = "tauri" | "webview";

type Point = { x: number; y: number };

const pickFailed = (e: unknown) => {
  appToast("error", describeError(e, i18n.t));
};

export function sendLocalFiles(desk: DesktopSession, folder = false): Promise<void> {
  if (folder) return pickLocalPath({ directory: true }).then((dir) => desk.offerFiles(dir ? [dir] : []), pickFailed);
  if (isMobilePlatform(getPlatformSync())) return uploadPick().then((files) => desk.sendContent(files), pickFailed);
  return pickLocalPaths().then((paths) => desk.offerFiles(paths), pickFailed);
}

// iPad drags from other apps reach only the WebView; Android phones get no drag at all.
export function desktopDropSource(platform: string | null, compact: boolean): DesktopDropSource | null {
  if (platform === "ios") return "webview";
  return compact ? null : "tauri";
}

export function useDesktopDrop(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  areaRef: RefObject<HTMLDivElement | null>,
  desk: DesktopSession,
  source: DesktopDropSource | null,
  reason: string | undefined,
): DropHover | null {
  const [hover, setHover] = useState<DropHover | null>(null);
  const scope = useWorkspaceWindow();
  const doc = useWindowDocument();

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const locate = (point: Point) => {
      const canvas = canvasRef.current;
      return canvas ? pointOnRemote(point.x, point.y, canvas.getBoundingClientRect(), canvas.width, canvas.height) : null;
    };
    const insideArea = (point: Point) => {
      const area = areaRef.current;
      if (!area || !area.contains(doc.elementFromPoint(point.x, point.y))) return null;
      const box = area.getBoundingClientRect();
      const inside = point.x >= box.left && point.x < box.left + box.width && point.y >= box.top && point.y < box.top + box.height;
      return inside ? box : null;
    };
    const hoverAt = (point: Point, count?: number) => {
      const box = insideArea(point);
      if (!box) {
        setHover(null);
        return;
      }
      const marker = locate(point) && { left: point.x - box.left, top: point.y - box.top };
      setHover((prev) => ({ count: count ?? prev?.count ?? null, marker }));
    };
    const dropPoint = (point: Point) => (reason || !insideArea(point) ? null : locate(point));

    if (source === "webview") {
      unlisten = listenFileDrag(windowOf(doc), {
        over: (x, y) => {
          hoverAt({ x, y });
          return !!dropPoint({ x, y });
        },
        leave: () => setHover(null),
        drop: (x, y, data) => {
          setHover(null);
          const at = dropPoint({ x, y });
          if (!at) return;
          void droppedFiles(data).then((files) => (files.length ? desk.sendContent(files, at) : undefined)).catch(() => {});
        },
      });
    } else {
      void (async () => {
        const webview = await webviewOf(scope);
        if (!webview || cancelled) return;
        const off = await webview.onDragDropEvent(({ payload }) => {
          if (payload.type === "enter" || payload.type === "over") {
            hoverAt(tauriDropPoint(payload.position, doc), "paths" in payload ? payload.paths.length : undefined);
          } else if (payload.type === "drop") {
            setHover(null);
            const at = payload.paths.length ? dropPoint(tauriDropPoint(payload.position, doc)) : null;
            if (at) void desk.offerFiles(payload.paths, at).catch(() => {});
          } else {
            setHover(null);
          }
        });
        if (cancelled) off();
        else unlisten = off;
      })();
    }
    return () => {
      cancelled = true;
      unlisten?.();
      setHover(null);
    };
  }, [source, reason, desk, scope, doc, canvasRef, areaRef]);

  return hover;
}
