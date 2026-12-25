import { useCallback, useEffect, useRef, useState, type DragEvent, type RefObject } from "react";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import type { Translate } from "@/i18n/translate";
import { webviewOf } from "@/lib/windowWebview";
import { DEFAULT_EDITOR_MAX_BYTES, fsReadBytes } from "@/services/sftp";
import { baseName } from "@/services/sshConfig/hostFields";
import { useWindowDocument, useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { isMobilePlatform, usePlatform } from "@/utils/platform";
import { tauriDropPoint } from "@/utils/tauriDropPoint";

export interface DroppedFileBytes {
  name: string;
  bytes: Uint8Array;
}

export type FileDropError =
  | { kind: "too_large"; name: string; limit: number }
  | { kind: "unreadable"; name: string };

export interface UseFileDropZoneOptions {
  disabled?: boolean;
  multiple?: boolean;
  maxBytes?: number;
  onFiles: (files: DroppedFileBytes[]) => void;
  onError?: (err: FileDropError) => void;
}

export interface FileDropZoneProps {
  onDragEnter: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
}

export function formatFileDropError(err: FileDropError, t: Translate): string {
  return err.kind === "too_large"
    ? t("keychain.dropZone.tooLarge", { name: err.name, limit: formatSize(err.limit) })
    : t("keychain.dropZone.errorNamed", { name: err.name });
}

const carriesFiles = (e: DragEvent) =>
  !e.dataTransfer?.types.length ? (e.dataTransfer?.files.length ?? 0) > 0 : e.dataTransfer.types.includes("Files");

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

  const deliver = useCallback((reads: Promise<DroppedFileBytes>[]) => {
    void Promise.all(reads).then(
      (files) => latestRef.current.onFiles(files),
      (err: FileDropError) => latestRef.current.onError?.(err),
    );
  }, []);

  const loadWebFiles = useCallback((list: FileList | readonly File[] | null | undefined) => {
    if (disabled || !list?.length) return;
    const chosen = multiple ? Array.from(list) : [list[0]];
    deliver(chosen.map(async (file) => {
      if (file.size > maxBytes) {
        const err: FileDropError = { kind: "too_large", name: file.name, limit: maxBytes };
        throw err;
      }
      try {
        return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
      } catch {
        const err: FileDropError = { kind: "unreadable", name: file.name };
        throw err;
      }
    }));
  }, [deliver, disabled, maxBytes, multiple]);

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
      const { x, y } = tauriDropPoint(pos, doc, platformRef.current);
      return el.contains(doc.elementFromPoint(x, y));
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
          deliver(chosen.map(async (path) => {
            const name = baseName(path);
            try {
              return { name, bytes: await fsReadBytes(path, maxBytes) };
            } catch (e) {
              const tooLarge = typeof e === "object" && e !== null && (e as { kind?: unknown }).kind === "too_large";
              const limit = tooLarge && typeof (e as { limit?: unknown }).limit === "number"
                ? (e as { limit: number }).limit
                : maxBytes;
              const err: FileDropError = tooLarge ? { kind: "too_large", name, limit } : { kind: "unreadable", name };
              throw err;
            }
          }));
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
  }, [clearDrag, deliver, disabled, doc, maxBytes, mobile, multiple, scope]);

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
