import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  desktopClose, getDesktop, remoteSize, subscribeDesktops, unencrypted, type DesktopOpened, type DesktopScale, type DesktopSession,
  type DesktopState,
} from "@/services/remoteDesktop";
import { useSessionStore } from "@/stores/sessionStore";
import { useTransferQueueStore } from "@/stores/transferQueueStore";
import { useDevicePixelRatio } from "@/hooks/useDevicePixelRatio";
import { useHardwareKeyboard, usePlatform } from "@/utils/platform";
import { useWindowDocument, windowOf } from "@/stores/workspaceWindowScope";
import { WarningNote } from "@/components/shared/VaultUnavailableNote";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { DesktopToolbar } from "./DesktopToolbar";
import { DesktopDropOverlay } from "./DesktopDropOverlay";
import { FilesTray } from "./FilesTray";
import { filesDisabledReason, type RemoteList } from "@/lib/desktop/remoteFiles";
import { pointerCss, pointerScale } from "@/lib/desktop/pointer";
import { CTRL_ALT_DEL, fitted, SUPER_TAP } from "./input";
import { desktopDropSource, sendLocalFiles, useDesktopDrop } from "./useDesktopDrop";
import { useDesktopInput } from "./useDesktopInput";
import { useDesktopTouch } from "./useDesktopTouch";
import { useSoftKeyboard } from "./useSoftKeyboard";

const NO_FILES: RemoteList = { listId: 0, files: [], rows: [] };

interface ViewProps { sessionId: string; visible: boolean; active: boolean; compact?: boolean }

export function DesktopView({ sessionId, ...rest }: ViewProps) {
  const desk = useSyncExternalStore(subscribeDesktops, () => getDesktop(sessionId));
  const state = useSyncExternalStore(subscribeDesktops, () => desk?.state);
  if (!desk || !state?.info) return null;
  return <DesktopScreen desk={desk} state={state} info={state.info} {...rest} />;
}

function usePageVisible(doc: Document): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    doc.addEventListener("visibilitychange", onChange);
    return () => doc.removeEventListener("visibilitychange", onChange);
  }, [doc]);
  return useSyncExternalStore(subscribe, () => doc.visibilityState === "visible");
}

const RESIZE_DEBOUNCE_MS = 300;

function useRemoteResize(areaRef: RefObject<HTMLDivElement | null>, desk: DesktopSession, dpr: number, enabled: boolean) {
  useEffect(() => {
    const area = areaRef.current;
    if (!area || !enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = () => desk.requestSize(remoteSize(area.clientWidth, area.clientHeight, dpr));
    const observer = new (windowOf(area).ResizeObserver)(() => {
      clearTimeout(timer);
      timer = setTimeout(send, RESIZE_DEBOUNCE_MS);
    });
    observer.observe(area);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [areaRef, desk, dpr, enabled]);
}

/** CSS pixels per remote pixel as drawn. The bounding box includes the UI scale, whose changes resize the area. */
function usePictureScale(
  areaRef: RefObject<HTMLDivElement | null>, canvasRef: RefObject<HTMLCanvasElement | null>, width: number, height: number, dpr: number, mode: DesktopScale,
): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const area = areaRef.current;
    const canvas = canvasRef.current;
    if (!area || !canvas) return;
    const observer = new (windowOf(area).ResizeObserver)(() => setScale(fitted(canvas.getBoundingClientRect(), width, height)?.scale ?? 1));
    observer.observe(area);
    return () => observer.disconnect();
  }, [areaRef, canvasRef, width, height, dpr, mode]);
  return scale;
}

function DesktopScreen({ desk, state, info, visible, active, compact = false }: Omit<ViewProps, "sessionId"> & {
  desk: DesktopSession; state: DesktopState; info: DesktopOpened;
}) {
  const { t } = useTranslation();
  const doc = useWindowDocument();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const keyboardRef = useRef<HTMLTextAreaElement>(null);
  const { scale } = state;
  const native = scale !== "fit";
  const [fullscreen, setFullscreen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [warningDismissed, setWarningDismissed] = useState(desk.warningDismissed);
  const pageVisible = usePageVisible(doc);
  const hwKeyboard = useHardwareKeyboard();
  const platform = usePlatform();
  const shown = visible && pageVisible;
  const batcher = useDesktopInput(canvasRef, keyboardRef, desk);
  useDesktopTouch(canvasRef, areaRef, keyboardRef, desk, batcher, scale === "fit", state.width, state.height);
  const softKeyboard = useSoftKeyboard(keyboardRef, batcher, desk);
  const dpr = useDevicePixelRatio(windowOf(doc));
  useRemoteResize(areaRef, desk, dpr, scale === "remote");

  useEffect(() => {
    const canvas = canvasRef.current;
    return canvas ? desk.attach(canvas) : undefined;
  }, [desk]);

  useEffect(() => desk.setVisible(shown), [desk, shown]);
  useEffect(() => () => desk.setVisible(false), [desk]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const focused = doc.activeElement;
    if (active && visible && canvas && (!focused || focused === doc.body || rootRef.current?.contains(focused))) {
      canvas.focus({ preventScroll: true });
    }
  }, [active, visible, doc]);

  useEffect(() => {
    const onChange = () => setFullscreen(!!rootRef.current && doc.fullscreenElement === rootRef.current);
    doc.addEventListener("fullscreenchange", onChange);
    return () => doc.removeEventListener("fullscreenchange", onChange);
  }, [doc]);

  const refocus = <A extends unknown[]>(run: (...args: A) => void) => (...args: A) => {
    run(...args);
    canvasRef.current?.focus({ preventScroll: true });
  };
  const toggleFullscreen = () => {
    if (doc.fullscreenElement) void doc.exitFullscreen().catch(() => {});
    else void rootRef.current?.requestFullscreen().catch(() => {});
  };
  const disconnect = () => {
    void desktopClose(desk.id).catch(() => {});
    useSessionStore.getState().markError(desk.id, t("desktop.disconnected"));
  };
  const dismissWarning = () => {
    desk.warningDismissed = true;
    setWarningDismissed(true);
  };
  const closeFiles = useCallback(() => setFilesOpen(false), []);
  const filesReason = filesDisabledReason(state.protocol, state.fileCopy, state.viewOnly, t);
  const copied = state.remoteFiles ?? NO_FILES;
  const cursorScale = pointerScale(usePictureScale(areaRef, canvasRef, state.width, state.height, dpr, scale), dpr);
  const cursor = useMemo(() => pointerCss(state.cursor, cursorScale, platform !== "linux"), [state.cursor, cursorScale, platform]);
  const dropHover = useDesktopDrop(canvasRef, areaRef, desk, active && visible ? desktopDropSource(platform, compact) : null, filesReason);

  return (
    <div ref={rootRef} className="absolute inset-0 flex flex-col bg-(--t-bg-terminal)">
      {compact && (
        <textarea
          ref={keyboardRef}
          tabIndex={-1}
          aria-label={t("desktop.toolbar.keyboard")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="absolute left-0 top-0 w-px h-px p-0 border-0 opacity-0 resize-none overflow-hidden pointer-events-none text-[16px]"
        />
      )}
      <DesktopToolbar
        compact={compact}
        superKey={!compact || hwKeyboard}
        files={{
          count: copied.rows.length,
          reason: filesReason,
          open: filesOpen && !filesReason,
          onToggle: () => setFilesOpen((open) => !open),
          tray: (
            <FilesTray list={copied} items={state.fileItems} autoFetchOnce={() => desk.autoFetchOnce()} fetchFiles={(indices, dest) => desk.fetchFiles(indices, dest)} zipFolder={(listId, index) => desk.zipFolder(listId, index)} cancelTransfer={(id) => void useTransferQueueStore.getState().cancelTransfer(id)} dragOut={(index, paths) => desk.dragOut(index, paths)} onSend={(folder) => void sendLocalFiles(desk, folder)} onClose={closeFiles} />
          ),
        }}
        scale={scale}
        canResize={state.canResize}
        viewOnly={state.viewOnly}
        fullscreen={fullscreen}
        keyboardOpen={softKeyboard.open}
        onKeyboard={softKeyboard.toggle}
        onScale={refocus((next: DesktopScale) => desk.setScale(next))}
        onViewOnly={refocus((next: boolean) => desk.setViewOnly(next))}
        onCtrlAltDel={refocus(() => batcher.push(...CTRL_ALT_DEL))}
        onSuper={refocus(() => batcher.push(...SUPER_TAP))}
        onFullscreen={refocus(toggleFullscreen)}
        onDisconnect={disconnect}
      />
      {unencrypted(info) && !warningDismissed && (
        <div className="flex items-center gap-2 px-2 pt-2 shrink-0">
          <WarningNote icon="lucide:shield-alert" text={t("desktop.warning.unencrypted")} className="flex-1" />
          <ToolbarButton compact icon="lucide:x" iconSize={16} label={t("common.action.dismiss")} onClick={dismissWarning} />
        </div>
      )}
      <div className="relative flex-1 min-h-0">
        <div ref={areaRef} className={`absolute inset-0 ${native ? "overflow-auto flex" : "overflow-hidden"}`}>
          <canvas
            ref={canvasRef}
            tabIndex={0}
            aria-label={info.name}
            className={`block outline-hidden touch-none ${native ? "m-auto shrink-0" : "absolute inset-0 w-full h-full object-contain"}`}
            style={{
              cursor,
              ...(native && { width: state.width / dpr, height: state.height / dpr }),
            }}
          />
        </div>
        {dropHover && <DesktopDropOverlay reason={filesReason} marker={dropHover.marker} count={dropHover.count} />}
      </div>
    </div>
  );
}
