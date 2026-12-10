import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  desktopClose, getDesktop, subscribeDesktops, type DesktopOpened, type DesktopSession, type DesktopState,
} from "@/services/remoteDesktop";
import { useSessionStore } from "@/stores/sessionStore";
import { useWindowDocument, windowOf } from "@/stores/workspaceWindowScope";
import { WarningNote } from "@/components/shared/VaultUnavailableNote";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { DesktopToolbar, type DesktopScale } from "./DesktopToolbar";
import { CTRL_ALT_DEL, SUPER_TAP } from "./input";
import { useDesktopInput } from "./useDesktopInput";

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

const unencrypted = (info: DesktopOpened) => !info.tunnelled && (info.security === "none" || info.security === "vnc_password");

function DesktopScreen({ desk, state, info, visible, active, compact = false }: Omit<ViewProps, "sessionId"> & {
  desk: DesktopSession; state: DesktopState; info: DesktopOpened;
}) {
  const { t } = useTranslation();
  const doc = useWindowDocument();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [scale, setScale] = useState<DesktopScale>("fit");
  const [fullscreen, setFullscreen] = useState(false);
  const [warningDismissed, setWarningDismissed] = useState(desk.warningDismissed);
  const pageVisible = usePageVisible(doc);
  const shown = visible && pageVisible;
  const batcher = useDesktopInput(canvasRef, desk);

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

  const refocus = (run: () => void) => () => {
    run();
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
  const dpr = windowOf(doc).devicePixelRatio || 1;

  return (
    <div ref={rootRef} className="absolute inset-0 flex flex-col bg-(--t-bg-terminal)">
      <DesktopToolbar
        compact={compact}
        scale={scale}
        fullscreen={fullscreen}
        onScale={(next) => {
          setScale(next);
          canvasRef.current?.focus({ preventScroll: true });
        }}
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
      <div className={`relative flex-1 min-h-0 ${scale === "fit" ? "overflow-hidden" : "overflow-auto flex"}`}>
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label={info.name}
          className={`block outline-hidden touch-none ${scale === "fit" ? "absolute inset-0 w-full h-full object-contain" : "m-auto shrink-0"}`}
          style={{
            cursor: state.cursor,
            ...(scale === "actual" && { width: state.width / dpr, height: state.height / dpr }),
          }}
        />
      </div>
    </div>
  );
}
