import { useEffect, useState, type RefObject } from "react";
import { webviewOf } from "@/lib/windowWebview";
import { pickLocalPath, pickLocalPaths } from "@/services/sftp";
import { stageContentFiles, stagePickedFiles } from "@/services/uploads";
import { getPlatformSync, isMobilePlatform } from "@/utils/platform";
import { appToast } from "@/services/appToast";
import { describeError } from "@/services/backendErrors";
import i18n from "@/i18n";
import type { DesktopSession } from "@/services/remoteDesktop";
import { useWindowDocument, useWorkspaceWindow, windowOf } from "@/stores/workspaceWindowScope";
import { droppedFiles, listenFileDrag } from "@/components/shared/webviewFileDrop";
import { pointOnRemote } from "./input";
import type { DropMarker } from "./DesktopDropOverlay";

export interface DropHover { count: number | null; marker: DropMarker | null }

export type DropSource = "tauri" | "webview";

type Point = { x: number; y: number };
type Picked = { paths: string[]; release?: () => Promise<void> };

const pickFolder = (): Promise<Picked> => pickLocalPath({ directory: true }).then((dir) => ({ paths: dir ? [dir] : [] }));
const pickFiles = (): Promise<Picked> => (isMobilePlatform(getPlatformSync()) ? stagePickedFiles() : pickLocalPaths().then((paths) => ({ paths })));

function offerPicked(desk: DesktopSession, picked: Promise<Picked>, at?: Point): Promise<void> {
  return picked.then(
    ({ paths, release }) => desk.offerFiles(paths, at, release),
    (e) => {
      appToast("error", describeError(e, i18n.t));
    },
  );
}

export function sendLocalFiles(desk: DesktopSession, folder = false): Promise<void> {
  return offerPicked(desk, folder ? pickFolder() : pickFiles());
}

// iPad drags from other apps reach only the WebView; Android phones get no drag at all.
export function desktopDropSource(platform: string | null, compact: boolean): DropSource | null {
  if (platform === "ios") return "webview";
  return compact ? null : "tauri";
}

export function useDesktopDrop(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  areaRef: RefObject<HTMLDivElement | null>,
  desk: DesktopSession,
  source: DropSource | null,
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
      const box = areaRef.current?.getBoundingClientRect();
      const inside = box && point.x >= box.left && point.x < box.left + box.width && point.y >= box.top && point.y < box.top + box.height;
      return inside ? box : null;
    };
    const hoverAt = (point: Point, count: number | null | undefined) => {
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
        over: (x, y, count) => hoverAt({ x, y }, count),
        leave: () => setHover(null),
        drop: (x, y, data) => {
          setHover(null);
          const at = dropPoint({ x, y });
          if (!at) return;
          const { files, folders } = droppedFiles(data);
          if (folders) appToast("warning", i18n.t("desktop.files.phoneFilesOnly"));
          if (files.length) void offerPicked(desk, stageContentFiles(files), at).catch(() => {});
        },
      });
    } else {
      const cssPoint = (position: Point) => {
        const dpr = windowOf(doc).devicePixelRatio || 1;
        return { x: position.x / dpr, y: position.y / dpr };
      };
      void (async () => {
        const webview = await webviewOf(scope);
        if (!webview || cancelled) return;
        const off = await webview.onDragDropEvent(({ payload }) => {
          if (payload.type === "enter" || payload.type === "over") {
            hoverAt(cssPoint(payload.position), "paths" in payload ? payload.paths.length : undefined);
          } else if (payload.type === "drop") {
            setHover(null);
            const at = payload.paths.length ? dropPoint(cssPoint(payload.position)) : null;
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
