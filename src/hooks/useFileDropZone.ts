import { useCallback, useEffect, useRef, useState, type DragEvent, type RefObject } from "react";
import { webviewOf } from "@/lib/windowWebview";
import { DEFAULT_EDITOR_MAX_BYTES, fsReadBytes } from "@/services/sftp";
import { useWindowDocument, useWorkspaceWindow, windowOf } from "@/stores/workspaceWindowScope";
import { getPlatformSync, isMobilePlatform, usePlatform } from "@/utils/platform";

export interface DroppedFileBytes {
  name: string;
  bytes: Uint8Array;
}

export interface UseFileDropZoneOptions {
  disabled?: boolean;
  multiple?: boolean;
  maxBytes?: number;
  onFiles: (files: DroppedFileBytes[]) => void;
  onError?: () => void;
}

export interface FileDropZoneProps {
  onDragEnter: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
}

const carriesFiles = (e: DragEvent) =>
  !e.dataTransfer?.types.length ? (e.dataTransfer?.files.length ?? 0) > 0 : e.dataTransfer.types.includes("Files");

const baseName = (path: string) => path.split(/[/\\]/).pop() || path;

// Tauri's `dragDropEnabled: true` intercepts OS drops into `webview.onDragDropEvent` on desktop
// (while WebKitGTK still forwards `drag-motion` to DOM `dragenter`), so both paths are coordinated here.
export function useFileDropZone<T extends HTMLElement = HTMLDivElement>({
  disabled = false,
  multiple = false,
  maxBytes = DEFAULT_EDITOR_MAX_BYTES,
  onFiles,
  onError,
}: UseFileDropZoneOptions): {
  ref: RefObject<T | null>;
  dragging: boolean;
  dropProps: FileDropZoneProps;
  loadWebFiles: (files: FileList | readonly File[] | null | undefined) => void;
} {
  const ref = useRef<T | null>(null);
  const depthRef = useRef(0);
  const [domDragging, setDomDragging] = useState(false);
  const [osDragging, setOsDragging] = useState(false);
  const latestRef = useRef({ onFiles, onError });
  latestRef.current = { onFiles, onError };
  const scope = useWorkspaceWindow();
  const doc = useWindowDocument();
  const platform = usePlatform();
  const platformRef = useRef(platform);
  platformRef.current = platform;
  const mobile = isMobilePlatform(platform);

  const clearDrag = useCallback(() => {
    depthRef.current = 0;
    setDomDragging(false);
    setOsDragging(false);
  }, []);

  const loadWebFiles = useCallback((list: FileList | readonly File[] | null | undefined) => {
    if (disabled || !list?.length) return;
    const chosen = multiple ? Array.from(list) : [list[0]];
    Promise.all(chosen.map(async (file) => {
      if (file.size > maxBytes) throw new Error("too_large");
      return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
    }))
      .then((files) => latestRef.current.onFiles(files))
      .catch(() => latestRef.current.onError?.());
  }, [disabled, maxBytes, multiple]);

  useEffect(() => {
    if (disabled || mobile) {
      clearDrag();
      return;
    }
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const hit = (pos: { x: number; y: number }) => {
      const el = ref.current;
      if (!el) return false;
      // Only Windows (WebView2 ScreenToClient) reports physical pixels in onDragDropEvent;
      // Linux (GTK3 widget coords) and macOS (AppKit NSView points) already report CSS pixels.
      const scale = (platformRef.current ?? getPlatformSync()) === "windows" ? (windowOf(doc).devicePixelRatio || 1) : 1;
      const x = pos.x / scale;
      const y = pos.y / scale;
      if (typeof doc.elementFromPoint === "function") return el.contains(doc.elementFromPoint(x, y));
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    };

    void (async () => {
      const webview = await webviewOf(scope).catch(() => null);
      if (!webview || cancelled) return;
      const off = await webview.onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") {
          if (hit(payload.position)) setOsDragging(true);
          else clearDrag();
        } else if (payload.type === "drop") {
          const inside = hit(payload.position);
          clearDrag();
          if (!inside || !payload.paths.length) return;
          const chosen = multiple ? payload.paths : payload.paths.slice(0, 1);
          void Promise.all(chosen.map(async (path) => ({
            name: baseName(path),
            bytes: await fsReadBytes(path, maxBytes),
          })))
            .then((files) => latestRef.current.onFiles(files))
            .catch(() => latestRef.current.onError?.());
        } else {
          clearDrag();
        }
      }).catch(() => undefined);
      if (!off) return;
      if (cancelled) off();
      else unlisten = off;
    })();

    return () => {
      cancelled = true;
      unlisten?.();
      clearDrag();
    };
  }, [clearDrag, disabled, doc, maxBytes, mobile, multiple, scope]);

  const dropProps: FileDropZoneProps = {
    onDragEnter: (e) => {
      if (disabled || !carriesFiles(e)) return;
      e.preventDefault();
      depthRef.current += 1;
      setDomDragging(true);
    },
    onDragOver: (e) => {
      if (disabled || !carriesFiles(e)) return;
      e.preventDefault();
    },
    onDragLeave: (e) => {
      if (disabled) return;
      e.preventDefault();
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setDomDragging(false);
    },
    onDrop: (e) => {
      if (disabled || !carriesFiles(e)) return;
      e.preventDefault();
      clearDrag();
      loadWebFiles(e.dataTransfer.files);
    },
  };

  return { ref, dragging: !disabled && (osDragging || domDragging), dropProps, loadWebFiles };
}
