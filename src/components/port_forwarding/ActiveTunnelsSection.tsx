import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "@iconify/react";
import { useUIStore } from "@/stores/uiStore";
import { useActiveTunnelCards } from "@/hooks/useActiveTunnelCards";
import { formatActiveTunnelLabel, getLocalTunnelHttpUrl } from "@/utils/tunnelFormat";
import { getConnectionIcon, getConnectionIconColor } from "@/utils/icons";
import { connectionIconKey } from "@/utils/iconOptions";
import { sessionLabel } from "@/utils/sessionLabel";
import { sessionUser } from "@/components/terminal/sessionOverlay";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { cardGridProps } from "@/components/shared/cardGrid";
import { SectionHeader, StatusPill } from "@/components/shared/SectionHeader";
import { StatusDot } from "@/components/shared/StatusDot";
import { TextActionButton } from "@/components/shared/TextActionButton";
import { TunnelStatusDot } from "@/components/shared/TunnelStatusDot";
import type { ActiveTunnel } from "@/types";
import { hostAndPort } from "@/utils/connectionType";
import { AlwaysForwardButton } from "./AlwaysForwardButton";

export function TunnelTypeBadge({ tunnelType }: { tunnelType: ActiveTunnel["tunnel_type"] }) {
  const { t } = useTranslation();
  if ((tunnelType ?? "local") === "local") {
    return <span className="text-3xs px-1 py-0.5 rounded-sm font-medium shrink-0 leading-none bg-blue-500/15 text-blue-400">{t("portForwarding.activeTunnels.local")}</span>;
  }
  if (tunnelType === "remote") {
    return <span className="text-3xs px-1 py-0.5 rounded-sm font-medium shrink-0 leading-none bg-amber-500/15 text-amber-400">{t("portForwarding.activeTunnels.remote")}</span>;
  }
  if (tunnelType === "dynamic") {
    return <span className="text-3xs px-1 py-0.5 rounded-sm font-medium shrink-0 leading-none bg-purple-500/20 text-purple-400">{t("portForwarding.activeTunnels.socks5")}</span>;
  }
  return null;
}

/** Whether detection or the user opened a tunnel; a detected port the user accepted needs no label. */
export function TunnelOriginBadge({ type }: { type: ActiveTunnel["origin"]["type"] }) {
  const { t } = useTranslation();
  if (type === "detected") return null;
  const auto = type === "auto";
  return (
    <span className={`text-3xs px-1 py-0.5 rounded-sm font-medium shrink-0 leading-none ${auto ? "bg-purple-500/20 text-purple-400" : "bg-(--t-bg-input) text-(--t-text-muted)"}`}>
      {auto ? t("portForwarding.activeTunnels.auto") : t("portForwarding.activeTunnels.adHoc")}
    </span>
  );
}

function TunnelCardRow({ dot, title, badges, detail, error, children }: { dot: ReactNode; title: string; badges?: ReactNode; detail: ReactNode; error?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-transparent bg-(--t-bg-elevated)/70 px-2.5 py-2 transition-colors hover-edge">
      {dot}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <p className="truncate text-sm font-semibold text-(--t-text-bright)">{title}</p>
          {badges}
        </div>
        <p className={`truncate text-xs font-mono ${error ? "text-(--t-status-error)" : "text-(--t-text-secondary)"}`}>{detail}</p>
      </div>
      {children}
    </div>
  );
}

export function ActiveTunnelsSection() {
  const { t } = useTranslation();
  const { sessionCards, totalTunnelCount, totalErrorCount, sectionTitleKey, alwaysForward, isKeyBusy, pause, forward, deleteActive, deletePaused } = useActiveTunnelCards();
  const layoutMode = useUIStore((s) => s.portForwardingLayoutMode);
  const collapsed = useUIStore((s) => s.activeTunnelsCollapsed);
  const toggleCollapsed = useUIStore((s) => s.toggleActiveTunnelsCollapsed);

  if (sessionCards.length === 0) return null;

  return (
    <div className="mb-4">
      <SectionHeader
        label={t(sectionTitleKey)}
        count={sessionCards.length}
        aside={<>
          {totalErrorCount > 0 && <StatusPill tone="error">{t("portForwarding.activeTunnels.errorCount", { count: totalErrorCount })}</StatusPill>}
          {totalTunnelCount > 0 && <StatusPill tone="connected">{t("portForwarding.activeTunnels.tunnelCount", { count: totalTunnelCount })}</StatusPill>}
        </>}
        collapsed={collapsed}
        onToggle={toggleCollapsed}
      />

      {!collapsed && <div {...cardGridProps(layoutMode, "wide")}>
        {sessionCards.map(({ session, connection, tunnels, suppressedPorts, detectedPorts, errorCount }) => {
          const displayIcon = connection ? connectionIconKey(connection) : null;
          const distroIcon = displayIcon ? getConnectionIcon(displayIcon) : null;
          const distroColor = displayIcon ? getConnectionIconColor(displayIcon) : "var(--t-bg-card-avatar)";
          const activeCount = tunnels.length - errorCount;
          const totalForwards = tunnels.length + suppressedPorts.length;

          return (
            <div
              key={session.id}
              className="group overflow-hidden rounded-[1.35rem] border border-(--t-border) bg-(--t-bg-card) transition-all duration-150 hover-edge hover:bg-(--t-bg-card-hover)"
              data-card="true"
            >
              <div
                className="relative flex items-center gap-3 px-4 py-4"
                style={{ background: `linear-gradient(135deg, color-mix(in srgb, ${distroColor} 24%, transparent), transparent 62%)` }}
              >
                <AvatarTile base={distroColor} icon={distroIcon ?? "lucide:server"} iconSize={30} className="h-14 w-14 rounded-2xl text-white" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <p className="truncate text-base font-bold text-(--t-text-bright)">{sessionLabel(session)}</p>
                    <StatusDot tone="connected" label={t("portForwarding.activeTunnels.connected")} />
                  </div>
                  <p className="truncate text-xs text-(--t-text-dim)">
                    {connection ? `${sessionUser(session, connection)}@${hostAndPort(connection)}` : session.id}
                  </p>
                </div>
                {totalForwards > 0 && (
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="rounded-md bg-(--t-bg-input) text-(--t-text-dim) border border-(--t-border) px-2 py-1 text-3xs font-semibold uppercase tracking-wider">
                      {t("portForwarding.activeTunnels.forwardCount", { count: totalForwards })}
                    </span>
                    {errorCount > 0 ? (
                      <span className="text-3xs font-medium text-(--t-status-error)">{t("portForwarding.activeTunnels.errorCount", { count: errorCount })}</span>
                    ) : (
                      <span className="text-3xs font-medium text-(--t-status-connected)">{t("portForwarding.activeTunnels.activeCountLabel", { count: activeCount })}</span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1.5 px-3 pb-3">
                {tunnels.map((tunnel) => {
                  const key = `${session.id}-${tunnel.id}`;
                  const deleteKey = `del-${session.id}-${tunnel.id}`;
                  const isBusy = isKeyBusy(key);
                  const isDeleting = isKeyBusy(deleteKey);
                  const isError = typeof tunnel.state === "object" && "error" in tunnel.state;
                  const errorMsg = isError ? (tunnel.state as { error: string }).error : null;
                  const portLabel = formatActiveTunnelLabel(tunnel);
                  const webUrl = !isError ? getLocalTunnelHttpUrl(tunnel.tunnel_type ?? "local", tunnel.remote_port, tunnel.local_port, tunnel.bind_host) : null;

                  return (
                    <TunnelCardRow
                      key={key}
                      dot={<TunnelStatusDot status={isError ? "error" : "active"} remoteListening={tunnel.remote_listening} />}
                      title={tunnel.tunnel_type === "dynamic"
                        ? t("portForwarding.activeTunnels.socksPortLabel", { port: tunnel.local_port })
                        : t("portForwarding.activeTunnels.portLabel", { port: tunnel.remote_port })}
                      badges={<><TunnelOriginBadge type={tunnel.origin.type} /><TunnelTypeBadge tunnelType={tunnel.tunnel_type} /></>}
                      detail={isError ? errorMsg : portLabel}
                      error={isError}
                    >
                      <button
                        onClick={(e) => { e.stopPropagation(); void pause(session.id, tunnel.id); }}
                        disabled={isBusy}
                        title={t("portForwarding.activeTunnels.pauseForwarding")}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--t-text-muted) transition-all hover:bg-amber-500/10 hover:text-amber-400 disabled:opacity-60"
                      >
                        {isBusy
                          ? <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />
                          : <Icon icon="lucide:pause" width={13} />
                        }
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); void deleteActive(session.id, tunnel); }}
                        disabled={isDeleting}
                        title={t("common.action.delete")}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--t-text-muted) transition-all hover:bg-red-500/10 hover:text-red-400 disabled:opacity-60"
                      >
                        {isDeleting
                          ? <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />
                          : <Icon icon="lucide:trash-2" width={13} />
                        }
                      </button>
                      {webUrl && (
                        <button
                          onClick={(e) => { e.stopPropagation(); void openUrl(webUrl); }}
                          title={t("portForwarding.activeTunnels.openUrl", { url: webUrl })}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--t-text-muted) transition-all hover:bg-blue-500/10 hover:text-blue-400"
                        >
                          <Icon icon="lucide:globe" width={13} />
                        </button>
                      )}
                    </TunnelCardRow>
                  );
                })}
                {suppressedPorts.map((port) => {
                  const key = `${session.id}-${port}`;
                  const isBusy = isKeyBusy(key);

                  return (
                    <TunnelCardRow
                      key={`suppressed-${session.id}-${port}`}
                      dot={<TunnelStatusDot status="idle" />}
                      title={t("portForwarding.activeTunnels.portLabel", { port })}
                      badges={<TunnelOriginBadge type="auto" />}
                      detail={`${port} → 127.0.0.1:${port}`}
                    >
                      <button
                        onClick={(e) => { e.stopPropagation(); void forward(session.id, port); }}
                        disabled={isBusy}
                        title={t("portForwarding.activeTunnels.resumeForwarding")}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--t-text-muted) transition-all hover:bg-green-500/10 hover:text-green-400 disabled:opacity-60"
                      >
                        {isBusy
                          ? <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />
                          : <Icon icon="lucide:play" width={13} />
                        }
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); deletePaused(session.id, port); }}
                        title={t("common.action.delete")}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--t-text-muted) transition-all hover:bg-red-500/10 hover:text-red-400"
                      >
                        <Icon icon="lucide:trash-2" width={13} />
                      </button>
                    </TunnelCardRow>
                  );
                })}
                {detectedPorts.map((port) => (
                  <TunnelCardRow
                    key={`detected-${session.id}-${port}`}
                    dot={<TunnelStatusDot status="idle" />}
                    title={t("portForwarding.activeTunnels.portLabel", { port })}
                    detail={t("terminal.ports.notForwarded")}
                  >
                    <TextActionButton label={t("terminal.ports.forward")} disabled={isKeyBusy(`${session.id}-${port}`)} onClick={() => void forward(session.id, port)} />
                  </TunnelCardRow>
                ))}
                {detectedPorts.length > 0 && <AlwaysForwardButton always={alwaysForward(session.id)} />}
              </div>
            </div>
          );
        })}
      </div>}
    </div>
  );
}
