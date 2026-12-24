import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useNotificationStore } from "@/stores/notificationStore";
import { useUIStore } from "@/stores/uiStore";
import { getToggle } from "@/stores/toggleSettingsStore";
import i18n from "@/i18n";
import { PORT_FORWARDING_ICON } from "@/lib/conceptIcons";
import { sessionToastHost } from "@/utils/toastHost";
import { useAlwaysForward } from "@/hooks/useAlwaysForward";
import { forwardOrNotify } from "@/services/detectedPorts";
import { useIsMobile } from "@/utils/platform";

interface PfPortDetectedPayload {
  session_id: string;
  port: number;
  tunnel_local_port: number;
}

interface PfPortsAskPayload {
  session_id: string;
  ports: number[];
}

interface PfAutoForwardCappedPayload {
  session_id: string;
  cap: number;
}

const BATCH_DELAY_MS = 800;
const ASK_DURATION_MS = 8000;

/** A phone snackbar shows no host label, so there the text names the host. */
function askMessage(ports: number[], hostName: string | undefined): string {
  const params = { port: ports[0], count: ports.length, host: hostName };
  if (ports.length === 1) return i18n.t(hostName ? "terminal.ports.toast.detectedOneOn" : "terminal.ports.toast.detectedOne", params);
  return i18n.t(hostName ? "terminal.ports.toast.detectedManyOn" : "terminal.ports.toast.detectedMany", params);
}

function openRightPortsPanel() {
  const { setRightPanelOpen, setRightPanelSection } = useUIStore.getState();
  setRightPanelSection("ports");
  setRightPanelOpen(true);
}

export function usePfToastBridge(openPorts: () => void = openRightPortsPanel) {
  const pendingPorts = useRef<PfPortDetectedPayload[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastIdRef = useRef<string | null>(null);
  const askToasts = useRef(new Map<string, { id: string; ports: number[] }>());
  const alwaysForward = useAlwaysForward();
  const alwaysForwardRef = useRef(alwaysForward);
  alwaysForwardRef.current = alwaysForward;
  const isMobile = useIsMobile();

  useEffect(() => {
    // Built per toast so the texts follow the current app language.
    const source = () => ({ kind: "plugin" as const, id: "__pf__", name: i18n.t("layout.nav.port-forwarding"), icon: PORT_FORWARDING_ICON });
    const viewPorts = () => ({ label: i18n.t("terminal.ports.toast.viewPorts"), onClick: openPorts });

    function flush() {
      const ports = pendingPorts.current;
      if (ports.length === 0) return;
      pendingPorts.current = [];

      const { addToast, updateToast } = useNotificationStore.getState();

      const message =
        ports.length === 1
          ? i18n.t("terminal.ports.toast.forwardedOne", { port: ports[0].port, localPort: ports[0].tunnel_local_port })
          : i18n.t("terminal.ports.toast.forwardedMany", { count: ports.length });
      const sessions = new Set(ports.map((p) => p.session_id));
      const host = sessions.size === 1 ? sessionToastHost(ports[0].session_id) : undefined;

      if (toastIdRef.current) {
        updateToast(toastIdRef.current, {
          message,
          host,
          duration: 5000,
          action: viewPorts(),
        });
      } else {
        const id = addToast({
          source: source(),
          host,
          type: "toast",
          message,
          severity: "info",
          duration: 5000,
          action: viewPorts(),
        });
        toastIdRef.current = id;
      }
    }

    const askPromise = listen<PfPortsAskPayload>("pf-ports-ask", ({ payload }) => {
      const sessionId = payload.session_id;
      const { toasts, addToast, updateToast, dismissToast } = useNotificationStore.getState();
      const shown = askToasts.current.get(sessionId);
      const live = shown && toasts.some((toast) => toast.id === shown.id) ? shown : undefined;
      const ports = [...new Set([...(live?.ports ?? []), ...payload.ports])];
      const host = sessionToastHost(sessionId);
      const always = alwaysForwardRef.current(sessionId);
      const closing = (run: () => void) => () => {
        run();
        const open = askToasts.current.get(sessionId);
        // The snackbar closes itself, with its exit animation.
        if (open && !isMobile) dismissToast(open.id);
      };
      const content = {
        message: askMessage(ports, isMobile ? host?.name : undefined),
        host,
        duration: ASK_DURATION_MS,
        action: ports.length === 1
          ? { label: i18n.t("terminal.ports.forward"), onClick: closing(() => void forwardOrNotify(sessionId, ports[0])) }
          : { label: i18n.t("terminal.ports.toast.viewPorts"), onClick: closing(openPorts) },
        secondaryAction: always && { label: i18n.t("terminal.ports.toast.always"), onClick: closing(() => void always()) },
      };
      if (live) updateToast(live.id, content);
      const id = live?.id ?? addToast({ source: source(), type: "toast", severity: "info", ...content });
      askToasts.current.set(sessionId, { id, ports });
    });

    const cappedPromise = listen<PfAutoForwardCappedPayload>("pf-auto-forward-capped", ({ payload }) => {
      if (!getToggle("forwarding-notifications")) return;
      useNotificationStore.getState().addToast({
        source: source(),
        host: sessionToastHost(payload.session_id),
        type: "toast",
        message: i18n.t("terminal.ports.toast.autoForwardCapped", { count: payload.cap }),
        severity: "warning",
        duration: 8000,
        action: viewPorts(),
      });
    });

    const unlistenPromise = listen<PfPortDetectedPayload>("pf-port-detected", ({ payload }) => {
      if (!getToggle("forwarding-notifications")) return;
      pendingPorts.current.push(payload);

      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        flush();
        // Allow a new toast for the next burst
        setTimeout(() => { toastIdRef.current = null; }, 5000);
      }, BATCH_DELAY_MS);
    });

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      unlistenPromise.then((f) => f());
      cappedPromise.then((f) => f());
      askPromise.then((f) => f());
    };
  }, [openPorts, isMobile]);
}
