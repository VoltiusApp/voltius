import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "@iconify/react";
import { useActiveTunnelCards } from "@/hooks/useActiveTunnelCards";
import { formatActiveTunnelLabel, getLocalTunnelHttpUrl } from "@/utils/tunnelFormat";
import { sessionLabel } from "@/utils/sessionLabel";
import { TunnelStatusDot } from "@/components/shared/TunnelStatusDot";
import { TunnelOriginBadge, TunnelTypeBadge } from "@/components/port_forwarding/ActiveTunnelsSection";
import { AlwaysForwardButton, HostPortsButton } from "@/components/port_forwarding/AlwaysForwardButton";
import { forwardingPause } from "@/services/detectedPorts";
import { TextActionButton } from "@/components/shared/TextActionButton";

function RowButton({ icon, label, busy, onTap }: { icon: string; label: string; busy?: boolean; onTap: () => void }) {
  return (
    <button aria-label={label} disabled={busy} onClick={onTap} className="shrink-0 p-2 text-(--t-text-primary) disabled:opacity-60">
      <Icon icon={busy ? "lucide:loader-circle" : icon} width={18} className={busy ? "animate-spin" : undefined} />
    </button>
  );
}

function TunnelRow({ dot, title, badges, detail, error, children }: { dot: ReactNode; title: string; badges: ReactNode; detail: string; error?: boolean; children: ReactNode }) {
  return (
    <div data-pf-active className="w-full flex items-center gap-3 px-4 py-2">
      <div className="w-9 flex justify-center">{dot}</div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-medium text-(--t-text-primary) truncate">{title}</span>
          {badges}
        </div>
        <div className={`text-2xs font-mono truncate ${error ? "text-red-400" : "text-(--t-text-dim)"}`}>{detail}</div>
      </div>
      {children}
    </div>
  );
}

/** Auto-detected and ad-hoc forwards of every connected host, which mobile has no Ports panel for. */
export default function MobileActiveTunnels() {
  const { t } = useTranslation();
  const { sessionCards, sectionTitleKey, alwaysForward, isKeyBusy, pause, forward, deletePaused } = useActiveTunnelCards({ keepPaused: true });
  if (sessionCards.length === 0) return null;

  return (
    <div data-pf-active-section className="pb-2">
      <div className="px-4 pt-2 pb-1 text-xs font-medium text-(--t-text-dim)">{t(sectionTitleKey)}</div>
      {sessionCards.map(({ session, state, tunnels, suppressedPorts, detectedPorts }) => {
        const autoForward = forwardingPause(t, session.id, state);
        return (
        <div key={session.id}>
          <div className="px-4 pt-1 text-2xs text-(--t-text-dim) truncate">{sessionLabel(session)}</div>
          {tunnels.map((tunnel) => {
            const isError = typeof tunnel.state === "object" && "error" in tunnel.state;
            const webUrl = isError ? null : getLocalTunnelHttpUrl(tunnel.tunnel_type ?? "local", tunnel.remote_port, tunnel.local_port, tunnel.bind_host);
            return (
              <TunnelRow
                key={tunnel.id}
                dot={<TunnelStatusDot status={isError ? "error" : "active"} remoteListening={tunnel.remote_listening} />}
                title={tunnel.tunnel_type === "dynamic"
                  ? t("portForwarding.activeTunnels.socksPortLabel", { port: tunnel.local_port })
                  : t("portForwarding.activeTunnels.portLabel", { port: tunnel.remote_port })}
                badges={<><TunnelOriginBadge type={tunnel.origin.type} /><TunnelTypeBadge tunnelType={tunnel.tunnel_type} /></>}
                detail={isError ? (tunnel.state as { error: string }).error : formatActiveTunnelLabel(tunnel)}
                error={isError}
              >
                {webUrl && <RowButton icon="lucide:globe" label={t("portForwarding.activeTunnels.openUrl", { url: webUrl })} onTap={() => void openUrl(webUrl)} />}
                <RowButton icon="lucide:pause" label={t("portForwarding.activeTunnels.pauseForwarding")} busy={isKeyBusy(`${session.id}-${tunnel.id}`)} onTap={() => void pause(session.id, tunnel.id)} />
              </TunnelRow>
            );
          })}
          {suppressedPorts.map((port) => (
            <TunnelRow
              key={`suppressed-${port}`}
              dot={<TunnelStatusDot status="idle" />}
              title={t("portForwarding.activeTunnels.portLabel", { port })}
              badges={<TunnelOriginBadge type="auto" />}
              detail={`${port} → 127.0.0.1:${port}`}
            >
              <RowButton icon="lucide:play" label={t("portForwarding.activeTunnels.resumeForwarding")} busy={isKeyBusy(`${session.id}-${port}`)} onTap={() => void forward(session.id, port)} />
              <RowButton icon="lucide:trash-2" label={t("common.action.delete")} onTap={() => deletePaused(session.id, port)} />
            </TunnelRow>
          ))}
          {detectedPorts.map((port) => (
            <TunnelRow
              key={`detected-${port}`}
              dot={<TunnelStatusDot status="idle" />}
              title={t("portForwarding.activeTunnels.portLabel", { port })}
              badges={null}
              detail={t("terminal.ports.notForwarded")}
            >
              <TextActionButton size="touch" label={t("terminal.ports.forward")} disabled={isKeyBusy(`${session.id}-${port}`)} onClick={() => void forward(session.id, port)} />
            </TunnelRow>
          ))}
          <HostPortsButton touch icon={autoForward.icon} label={autoForward.label} disabledReason={autoForward.disabledReason} onClick={() => void autoForward.toggle()} />
          {detectedPorts.length > 0 && <AlwaysForwardButton touch always={alwaysForward(session.id)} />}
        </div>
        );
      })}
    </div>
  );
}
