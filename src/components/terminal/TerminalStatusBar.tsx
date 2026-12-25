import { writeClipboard } from "../../utils/clipboard";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { invoke } from "@/lib/invoke";
import { Icon } from "@iconify/react";
import { useHostPingStore } from "@/stores/hostPingStore";
import { usePluginStore, findRightPanelSectionWithFlag } from "@/stores/pluginStore";
import { useUIStore } from "@/stores/uiStore";
import { useStatusBarPresence } from "@/stores/statusBarStore";
import { useDismissBlockedReason } from "@/hooks/useSessionLocked";
import { closeSessionTabs } from "@/services/closeSession";
import { useSessionStore } from "@/stores/sessionStore";
import { useConnectedSince } from "@/services/sessionUptime";
import { serialAutoReconnectEnabled } from "@/stores/serialAutoReconnect";
import { useConnection } from "@/hooks/useAllConnections";
import { sessionAddress, sessionUserAtHost } from "@/components/terminal/sessionOverlay";
import { HostPortLabel } from "./HostPortLabel";
import { useStatusBarContributions } from "@/hooks/useStatusBarContributions";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { useHoverPopover } from "@/hooks/useHoverPopover";
import { usePfState } from "@/hooks/usePfStates";
import { forwardingPause } from "@/services/detectedPorts";
import { sshGetSystemInfo, type SystemInfo } from "@/services/ssh";
import { metricsStart, metricsStop, onMetricsSnapshot, type MetricsSnapshot } from "@/services/metrics";
import { getDistroIcon, getDistroColor, getDistroLabel } from "@/utils/icons";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { StatusDot } from "@/components/shared/StatusDot";
import { STATUS_STRIP_ITEM, StatusStrip, StatusStripBadge, StatusStripButton } from "@/components/shared/StatusStrip";
import { latencyColor, latencyTone, pingStatusTone } from "@/utils/statusTone";
import type { SerialConnectParams, SerialLine, SerialLines, TerminalTransport } from "@/types";
import { serialSendBreak } from "@/services/serial";
import type { TerminalStatusBarContributionContext } from "@/plugins/api";
import { PORT_FORWARDING_ICON } from "@/lib/conceptIcons";
import { pluginPanelId } from "./terminalPanels";
import { hostAndPort } from "@/utils/connectionType";


interface Props {
  sessionId: string;
  sessionType: TerminalTransport;
  connectionId: string;
  connectionName?: string;
  serialConfig?: SerialConnectParams;
  sessionStatus: "connecting" | "connected" | "disconnected" | "error";
  dimensions?: { cols: number; rows: number };
  visible?: boolean;
}

interface ConnectedSystemInfo {
  os_name: string;
  os_version: string;
  kernel_version: string;
  host_name: string;
  arch: string;
}

function sessionBadge(sessionType: Props["sessionType"], t: TFunction): string {
  if (sessionType === "ssh") return t("terminal.statusBar.badge.ssh");
  if (sessionType === "serial") return t("terminal.statusBar.badge.serial");
  if (sessionType === "telnet") return t("terminal.statusBar.badge.telnet");
  return t("terminal.statusBar.badge.local");
}

function localSystemIcon(osName: string): string {
  const os = osName.toLowerCase();
  if (os.includes("darwin") || os.includes("mac")) return "lucide:apple";
  if (os.includes("windows")) return "lucide:monitor";
  return getDistroIcon(osName || "linux");
}

function localSystemColor(osName: string): string {
  const os = osName.toLowerCase();
  if (os.includes("darwin") || os.includes("mac")) return "var(--t-text-dim)";
  if (os.includes("windows")) return "#0078D4";
  return getDistroColor(osName || "linux");
}

function localSystemLabel(info: ConnectedSystemInfo | null, t: TFunction): string {
  if (!info) return t("terminal.statusBar.localSystemFallback");
  const version = info.os_version ? ` ${info.os_version}` : "";
  return `${info.os_name || t("terminal.statusBar.localSystemFallback")}${version}`;
}

function cpuColor(pct: number): string {
  if (pct > 80) return "var(--t-status-error)";
  if (pct > 60) return "var(--t-status-warning)";
  return "var(--t-text-dim)";
}

function fmtMem(kb: number): string {
  if (kb < 1024 * 1024) return `${(kb / 1024).toFixed(0)}M`;
  return `${(kb / 1024 / 1024).toFixed(1)}G`;
}

function fmtNet(bps: number): string {
  if (bps < 1024) return `${bps.toFixed(0)}B`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)}K`;
  return `${(bps / 1024 / 1024).toFixed(1)}M`;
}

function fmtUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return `${d}d ${String(rh).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function sparklinePoints(values: number[], width: number, height: number): string {
  if (values.length < 2) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  return values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - ((v - min) / range) * (height - 2) - 1;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
}

const SPARKLINE_MAX = 20;
const statusBarIdentityGroupClass = "flex items-center h-full";

const SERIAL_LINES: SerialLine[] = ["dtr", "rts"];

function SerialLineControls({
  sessionId,
  lines,
  rtsFlowControlled,
  disabled,
}: {
  sessionId: string;
  lines: SerialLines | undefined;
  rtsFlowControlled: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const setSerialLine = useSessionStore((s) => s.setSerialLine);
  const [breaking, setBreaking] = useState(false);

  const sendBreak = () => {
    setBreaking(true);
    serialSendBreak(sessionId)
      .catch(() => {})
      .finally(() => setBreaking(false));
  };

  return (
    <>
      {SERIAL_LINES.map((line) => {
        const on = lines?.[line] ?? false;
        const label = line.toUpperCase();
        const flowControlled = line === "rts" && rtsFlowControlled;
        return (
          <StatusStripButton
            key={line}
            label={label}
            mono
            title={t(on ? "terminal.statusBar.serialLineOn" : "terminal.statusBar.serialLineOff", { line: label })}
            reason={flowControlled ? t("terminal.statusBar.serialRtsFlowControlled") : null}
            color={on ? "var(--t-accent)" : "var(--t-text-dim)"}
            disabled={disabled || flowControlled}
            onClick={() => void setSerialLine(sessionId, line, !on).catch(() => {})}
          />
        );
      })}
      <StatusStripButton
        label="BRK"
        mono
        title={t("terminal.statusBar.serialBreak")}
        color={breaking ? "var(--t-accent)" : "var(--t-text-dim)"}
        disabled={disabled || breaking}
        onClick={sendBreak}
      />
    </>
  );
}

export function TerminalStatusBar({ sessionId, sessionType, connectionId, connectionName, serialConfig, sessionStatus, dimensions, visible = true }: Props) {
  const { t } = useTranslation();
  const connection = useConnection(connectionId);
  const pingStatus = useHostPingStore((s) => s.statuses[connectionId]);
  const latencyMs = useHostPingStore((s) => s.latencies[connectionId]);
  const toggleRightPanel = useUIStore((s) => s.toggleRightPanel);
  const rightPanelSection = useUIStore((s) => s.rightPanelSection);
  const rightPanelOpen = useUIStore((s) => s.rightPanelOpen);
  // Not keyed by a literal section id — any registered section can opt in via
  // providesHostMetrics, so a squatted id can't inherit this integration.
  // First-registered flagged section wins if more than one sets the flag.
  const metricsSectionId = usePluginStore(
    (s) => findRightPanelSectionWithFlag(s.rightPanelSections, "providesHostMetrics")?.id ?? null,
  );
  const monitoringActive = metricsSectionId !== null;
  const reconnect = useSessionStore((s) => s.reconnect);
  const disconnectBlockedReason = useDismissBlockedReason(sessionId);
  const closeSerialPort = useSessionStore((s) => s.closeSerialPort);
  const setSerialAutoReconnect = useSessionStore((s) => s.setSerialAutoReconnect);
  const session = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId));
  const serialAutoReconnect = session ? serialAutoReconnectEnabled(session, connection) : true;
  const userAtHost = connection ? sessionUserAtHost(session, connection) : "";
  const address = connection ? sessionAddress(session, connection) : "";

  const pfState = usePfState(sessionType === "ssh" ? sessionId : null);
  const tunnels = pfState?.tunnels ?? [];
  const detectedCount = pfState?.detected_ports?.length ?? 0;
  const detectionLabel = pfState?.detect_mode === "off"
    ? t("terminal.statusBar.detectionOff")
    : detectedCount > 0 && t("terminal.statusBar.detectedPorts", { count: detectedCount });
  const [pulse, setPulse] = useState(false);
  const prevCountRef = useRef(0);

  const [metrics, setMetrics] = useState<MetricsSnapshot | null>(null);
  const streamIdRef = useRef<string | null>(null);
  const unlistenRef = useRef<(() => void) | null>(null);

  const { copied, flash: flashCopied } = useCopiedFlash(1200);

  const [uptime, setUptime] = useState<string | null>(null);

  const [showDimensions, setShowDimensions] = useState(false);
  const dimensionsTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // System info popover
  const distroPopover = useHoverPopover<HTMLDivElement>();
  const { copied: copiedDistro, flash: flashCopiedDistro } = useCopiedFlash(1200);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [localSystemInfo, setLocalSystemInfo] = useState<ConnectedSystemInfo | null>(null);
  const systemInfoFetchedRef = useRef(false);

  // SSH details are fetched lazily because they require a remote command.
  const handleDistroMouseEnter = useCallback(() => {
    distroPopover.show();
    if (systemInfoFetchedRef.current || sessionStatus !== "connected") return;
    systemInfoFetchedRef.current = true;
    if (sessionType === "ssh") {
      sshGetSystemInfo(sessionId).then(setSystemInfo).catch(() => {});
    }
  }, [distroPopover.show, sessionId, sessionType, sessionStatus]);

  useStatusBarPresence(visible);

  useEffect(() => {
    systemInfoFetchedRef.current = false;
    setSystemInfo(null);
    setLocalSystemInfo(null);
  }, [sessionId, sessionType]);

  useEffect(() => {
    if (sessionType !== "local" || sessionStatus !== "connected") return;
    let cancelled = false;
    invoke<ConnectedSystemInfo>("get_connected_system_info", {
      sessionId,
      sessionType,
      sessionName: connectionName ?? "Local",
    }).then((info) => {
      if (!cancelled) setLocalSystemInfo(info);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [sessionId, sessionType, sessionStatus, connectionName]);

  // Latency sparkline
  const latencyHistoryRef = useRef<number[]>([]);
  const latencyPopover = useHoverPopover<HTMLDivElement>();
  const [sparklineSnapshot, setSparklineSnapshot] = useState<number[]>([]);

  // CPU alert
  const [highCpu, setHighCpu] = useState(false);

  // Context menu
  const { pos: ctxPos, open: openCtx, close: closeCtx } = useContextMenu();

  // ── Latency history buffer ────────────────────────────────────────────────

  useEffect(() => {
    if (pingStatus === "up" && latencyMs !== undefined) {
      const buf = latencyHistoryRef.current;
      buf.push(latencyMs);
      if (buf.length > SPARKLINE_MAX) buf.shift();
    }
  }, [latencyMs, pingStatus]);

  // Snapshot the buffer when the popover opens so it stays stable during hover
  useEffect(() => {
    if (latencyPopover.open) setSparklineSnapshot([...latencyHistoryRef.current]);
  }, [latencyPopover.open]);

  // ── CPU alert hysteresis ──────────────────────────────────────────────────

  useEffect(() => {
    if (!metrics) { setHighCpu(false); return; }
    setHighCpu((prev) => {
      if (metrics.cpu_percent > 90) return true;
      if (metrics.cpu_percent < 85) return false;
      return prev;
    });
  }, [metrics]);

  // ── Dimensions flash ─────────────────────────────────────────────────────

  useEffect(() => {
    if (!dimensions) return;
    setShowDimensions(true);
    if (dimensionsTimeoutRef.current) clearTimeout(dimensionsTimeoutRef.current);
    dimensionsTimeoutRef.current = setTimeout(() => setShowDimensions(false), 2000);
  }, [dimensions?.cols, dimensions?.rows]);

  // ── Session uptime ────────────────────────────────────────────────────────

  const connectedAt = useConnectedSince(sessionStatus === "connected" ? sessionId : null);

  useEffect(() => {
    if (connectedAt === null) { setUptime(null); return; }
    if (!visible) return;
    const tick = () => setUptime(fmtUptime(Math.floor((Date.now() - connectedAt) / 1000)));
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [connectedAt, visible]);

  useEffect(() => {
    const count = tunnels.length;
    if (count !== prevCountRef.current && prevCountRef.current !== 0) {
      setPulse(true);
      const t = setTimeout(() => setPulse(false), 500);
      prevCountRef.current = count;
      return () => clearTimeout(t);
    }
    prevCountRef.current = count;
  }, [tunnels.length]);

  // ── Metrics stream ────────────────────────────────────────────────────────

  const stopStream = useCallback(async () => {
    unlistenRef.current?.();
    unlistenRef.current = null;
    if (streamIdRef.current) {
      await metricsStop(streamIdRef.current).catch(() => {});
      streamIdRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!monitoringActive || sessionType !== "ssh" || sessionStatus !== "connected") {
      stopStream();
      setMetrics(null);
      return;
    }
    if (!visible) return;

    let cancelled = false;
    (async () => {
      await stopStream();
      if (cancelled) return;
      try {
        const sid = await metricsStart(sessionId, true);
        if (cancelled) { metricsStop(sid).catch(() => {}); return; }
        streamIdRef.current = sid;
        const unlisten = await onMetricsSnapshot(sid, (s) => setMetrics(s));
        if (cancelled) { unlisten(); metricsStop(sid).catch(() => {}); return; }
        unlistenRef.current = unlisten;
      } catch { /* monitoring unavailable */ }
    })();

    return () => {
      cancelled = true;
      stopStream();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, sessionType, sessionStatus, monitoringActive, visible]);

  // ── Context menu items ────────────────────────────────────────────────────

  const copyHostText = sessionType === "ssh" && connection
    ? userAtHost
    : sessionType === "telnet" ? (connection ? hostAndPort(connection) : "") : (serialConfig?.port ?? "");

  const serialLabel = serialConfig
    ? t("panes.terminal.serialSubtitle", { port: serialConfig.port, baud: serialConfig.baud })
    : t("terminal.statusBar.serialFallback");

  const ctxItems = useMemo<ContextMenuItem[]>(() => {
    const disconnectItem: ContextMenuItem = {
      label: t("common.action.disconnect"),
      icon: "lucide:plug",
      danger: true,
      divider: true,
      disabledReason: disconnectBlockedReason,
      onClick: () => closeSessionTabs([sessionId]),
    };
    if (sessionType === "ssh" && connection) {
      const autoForward = forwardingPause(t, sessionId, pfState);
      return [
        {
          label: t("terminal.statusBar.copyLabel", { text: userAtHost }),
          icon: "lucide:copy",
          onClick: () => writeClipboard(userAtHost).catch(() => {}),
        },
        {
          label: t("terminal.statusBar.copyLabel", { text: connection.host }),
          icon: "lucide:server",
          onClick: () => writeClipboard(connection.host).catch(() => {}),
        },
        {
          label: t("terminal.statusBar.openPortsPanel"),
          icon: PORT_FORWARDING_ICON,
          onClick: () => toggleRightPanel("ports"),
        },
        {
          label: autoForward.label,
          icon: autoForward.icon,
          disabledReason: autoForward.disabledReason,
          onClick: () => void autoForward.toggle(),
        },
        disconnectItem,
      ];
    }
    // Serial copies its port, Telnet its address.
    if ((sessionType === "serial" || sessionType === "telnet") && copyHostText) {
      return [
        {
          label: t("terminal.statusBar.copyLabel", { text: copyHostText }),
          icon: "lucide:copy",
          onClick: () => writeClipboard(copyHostText).catch(() => {}),
        },
        disconnectItem,
      ];
    }
    if (sessionType === "local") {
      return [
        disconnectItem,
      ];
    }
    return [];
  }, [sessionType, connection, userAtHost, copyHostText, connectionName, sessionId, toggleRightPanel, disconnectBlockedReason, pfState, t]);

  const statusBarContributionContext = useMemo<TerminalStatusBarContributionContext>(() => ({
    sessionId,
    sessionType,
    connectionId,
    sessionStatus,
    connection,
    connectionName,
    serialConfig,
    dimensions,
  }), [sessionId, sessionType, connectionId, sessionStatus, connection, connectionName, serialConfig, dimensions]);

  const statusBarContributions = useStatusBarContributions(
    "terminal.statusBar.right",
    statusBarContributionContext,
  );

  const activeTunnelCount = tunnels.filter((t) => t.state === "active").length;
  const portsIsActive = rightPanelOpen && rightPanelSection === "ports";
  const metricsIsActive = rightPanelOpen && metricsSectionId !== null && rightPanelSection === pluginPanelId(metricsSectionId);
  const isConnected = sessionStatus === "connected";
  const isDisconnectedOrError = sessionStatus === "disconnected" || sessionStatus === "error";

  const dotTone = pingStatus === "up" ? latencyTone(latencyMs ?? 999) : pingStatusTone(pingStatus);

  const dotTitle = pingStatus === "up" && latencyMs !== undefined
    ? t("terminal.statusBar.pingUp", { ms: latencyMs })
    : pingStatus === "down"
    ? t("terminal.statusBar.pingDown")
    : t("terminal.statusBar.pingUnknown");

  const distroIcon = connection?.distro ? getDistroIcon(connection.distro) : null;
  const localOsName = localSystemInfo?.os_name ?? "linux";
  const systemIcon = sessionType === "ssh" ? distroIcon : sessionType === "local" ? localSystemIcon(localOsName) : null;
  const showDistroPopover = (sessionType === "ssh" && !!connection?.distro) || sessionType === "local";
  const systemInfoCopyText = sessionType === "ssh" && connection?.distro
    ? systemInfo
      ? `${systemInfo.pretty_name || getDistroLabel(connection.distro)}${systemInfo.kernel ? ` · ${systemInfo.kernel} ${systemInfo.arch}` : ""}`
      : getDistroLabel(connection.distro)
    : sessionType === "local"
    ? localSystemInfo
      ? `${localSystemLabel(localSystemInfo, t)}${localSystemInfo.kernel_version ? ` · ${localSystemInfo.kernel_version} ${localSystemInfo.arch}` : ""}`
      : t("terminal.statusBar.localSystemFallback")
    : "";

  const handleCopyHost = () => {
    if (!copyHostText) return;
    writeClipboard(copyHostText).then(() => flashCopied()).catch(() => {});
  };

  const handleCopySystemInfo = () => {
    if (!systemInfoCopyText) return;
    writeClipboard(systemInfoCopyText).catch(() => {});
    flashCopiedDistro();
  };

  const borderTopColor = sessionStatus === "error"
    ? "color-mix(in srgb, var(--t-status-error) 60%, transparent)"
    : sessionStatus === "disconnected"
    ? "color-mix(in srgb, var(--t-status-error) 40%, transparent)"
    : "var(--t-border)";

  // Jump host breadcrumb
  const jumpHosts = connection?.jump_hosts;
  const jumpLabel = jumpHosts?.length
    ? jumpHosts[0].host + (jumpHosts.length > 1 ? ` +${jumpHosts.length - 1}` : "")
    : null;

  // Sparkline stats
  const spMin = sparklineSnapshot.length ? Math.min(...sparklineSnapshot) : 0;
  const spMax = sparklineSnapshot.length ? Math.max(...sparklineSnapshot) : 0;
  const spAvg = sparklineSnapshot.length
    ? Math.round(sparklineSnapshot.reduce((a, b) => a + b, 0) / sparklineSnapshot.length)
    : 0;
  const spPoints = sparklinePoints(sparklineSnapshot, 80, 20);

  return (
    <>
      <StatusStrip borderTopColor={borderTopColor} onContextMenu={ctxItems.length ? openCtx : undefined}>
        {/* Left: connection info */}
        <div className={`flex items-center gap-2 h-full${sessionStatus === "connecting" ? " statusbar-connecting-pulse" : ""}`}>
          <StatusStripBadge>{sessionBadge(sessionType, t)}</StatusStripBadge>
          {sessionType === "ssh" && connection && (
            <>
              {/* Dot + latency: hover area for sparkline */}
              <div
                style={{ position: "relative", display: "flex", alignItems: "center", gap: 4 }}
                ref={latencyPopover.triggerRef}
                {...latencyPopover.bind}
              >
                <StatusDot tone={dotTone} size="sm" label={dotTitle} />
                {pingStatus === "up" && latencyMs !== undefined && (
                  <span style={{ color: latencyColor(latencyMs), fontVariantNumeric: "tabular-nums" }}>
                    {latencyMs}ms
                  </span>
                )}
                {/* Sparkline popover */}
                {latencyPopover.open && sparklineSnapshot.length >= 2 && (
                  <div
                    style={{
                      position: "absolute",
                      bottom: "calc(100% + 6px)",
                      left: 0,
                      background: "var(--t-bg-card)",
                      borderRadius: 8,
                      padding: "8px 10px",
                      zIndex: 50,
                      boxShadow: "var(--t-ring), var(--t-elev-2)",
                      pointerEvents: "none",
                    }}
                  >
                    <svg width={80} height={20} style={{ display: "block" }}>
                      <polyline
                        points={spPoints}
                        fill="none"
                        stroke={latencyColor(spAvg)}
                        strokeWidth={1.5}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    </svg>
                    <div
                      style={{
                        marginTop: 4,
                        display: "flex",
                        gap: 8,
                        color: "var(--t-text-dim)",
                        fontSize: 10,
                        fontVariantNumeric: "tabular-nums",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span>{t("terminal.statusBar.sparklineMin", { value: spMin })}</span>
                      <span>{t("terminal.statusBar.sparklineAvg", { value: spAvg })}</span>
                      <span>{t("terminal.statusBar.sparklineMax", { value: spMax })}</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Jump host breadcrumb */}
              {jumpLabel && (
                <>
                  <span
                    style={{
                      color: "var(--t-text-dim)",
                      maxWidth: 80,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {jumpLabel}
                  </span>
                  <Icon icon="lucide:arrow-right" width={9} className="text-(--t-text-dim)" style={{ flexShrink: 0 }} />
                </>
              )}

              <div className={statusBarIdentityGroupClass}>
                {systemIcon && showDistroPopover && (
                  <div
                    className={`flex items-center px-1 ${STATUS_STRIP_ITEM}`}
                    style={{ position: "relative", display: "flex", alignItems: "center" }}
                    ref={distroPopover.triggerRef}
                    onMouseEnter={handleDistroMouseEnter}
                    onMouseLeave={distroPopover.close}
                  >
                    <Icon
                      icon={systemIcon}
                      width={12}
                      style={{ flexShrink: 0, color: "var(--t-text-dim)", cursor: "pointer" }}
                      onClick={showDistroPopover ? handleCopySystemInfo : undefined}
                    />
                    {distroPopover.open && (
                      <div
                        style={{
                          position: "absolute",
                          bottom: "calc(100% + 6px)",
                          left: 0,
                          background: "var(--t-bg-card)",
                          borderRadius: 8,
                          padding: "8px 12px",
                          zIndex: 50,
                          boxShadow: "var(--t-ring), var(--t-elev-2)",
                          pointerEvents: "none",
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          whiteSpace: "nowrap",
                        }}
                      >
                        <Icon
                          icon={systemIcon}
                          width={22}
                          style={{
                            color: getDistroColor(connection?.distro ?? "linux"),
                            flexShrink: 0,
                          }}
                        />
                        {copiedDistro ? (
                          <span style={{ color: "var(--t-text-primary)", fontSize: 11 }}>{t("terminal.statusBar.copiedBang")}</span>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                            <span style={{ color: "var(--t-text-primary)", fontSize: 11 }}>
                              {systemInfo?.pretty_name || getDistroLabel(connection!.distro!)}
                            </span>
                            {systemInfo?.kernel && (
                              <span style={{ color: "var(--t-text-dim)", fontSize: 10 }}>
                                {systemInfo.kernel} · {systemInfo.arch}
                              </span>
                            )}
                            {!systemInfo && (
                              <span style={{ color: "var(--t-text-dim)", fontSize: 10 }}>{t("terminal.statusBar.loadingEllipsis")}</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <span
                  title={address}
                  onClick={handleCopyHost}
                  className={`flex items-center px-1 text-(--t-text-dim) ${STATUS_STRIP_ITEM}`}
                  style={{
                    maxWidth: 200,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    cursor: "pointer",
                  }}
                >
                  {copied ? t("terminal.statusBar.copiedBang") : <HostPortLabel address={address} />}
                </span>
              </div>
              {isDisconnectedOrError && (
                <StatusStripButton
                  icon="lucide:rotate-ccw"
                  title={t("terminal.statusBar.reconnectTitle")}
                  color="var(--t-status-error)"
                  onClick={() => void reconnect(sessionId)}
                />
              )}
            </>
          )}
          {sessionType === "local" && systemIcon && showDistroPopover && (
            <div
              className={`flex items-center px-1 ${STATUS_STRIP_ITEM}`}
              style={{ position: "relative", display: "flex", alignItems: "center" }}
              ref={distroPopover.triggerRef}
              onMouseEnter={handleDistroMouseEnter}
              onMouseLeave={distroPopover.close}
            >
              <Icon
                icon={systemIcon}
                width={12}
                style={{ flexShrink: 0, color: localSystemColor(localOsName), cursor: "pointer" }}
                onClick={handleCopySystemInfo}
              />
              {distroPopover.open && (
                <div
                  style={{
                    position: "absolute",
                    bottom: "calc(100% + 6px)",
                    left: 0,
                    background: "var(--t-bg-card)",
                    borderRadius: 8,
                    padding: "8px 12px",
                    zIndex: 50,
                    boxShadow: "var(--t-ring), var(--t-elev-2)",
                    pointerEvents: "none",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    whiteSpace: "nowrap",
                  }}
                >
                  <Icon icon={systemIcon} width={22} style={{ color: localSystemColor(localOsName), flexShrink: 0 }} />
                  {copiedDistro ? (
                    <span style={{ color: "var(--t-text-primary)", fontSize: 11 }}>{t("terminal.statusBar.copiedBang")}</span>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ color: "var(--t-text-primary)", fontSize: 11 }}>
                        {localSystemLabel(localSystemInfo, t)}
                      </span>
                      {localSystemInfo?.kernel_version && (
                        <span style={{ color: "var(--t-text-dim)", fontSize: 10 }}>
                          {localSystemInfo.kernel_version} · {localSystemInfo.arch}
                        </span>
                      )}
                      {localSystemInfo?.host_name && (
                        <span style={{ color: "var(--t-text-dim)", fontSize: 10 }}>
                          {localSystemInfo.host_name}
                        </span>
                      )}
                      {!localSystemInfo && (
                        <span style={{ color: "var(--t-text-dim)", fontSize: 10 }}>{t("terminal.statusBar.loadingEllipsis")}</span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {sessionType === "telnet" && (
            <span
              title={t("terminal.statusBar.telnetPlaintext")}
              className={`flex items-center gap-1 px-1 text-(--t-status-warning) ${STATUS_STRIP_ITEM}`}
              style={{ whiteSpace: "nowrap" }}
            >
              <Icon icon="lucide:shield-off" width={11} />
              {t("terminal.statusBar.telnetUnencrypted")}
            </span>
          )}
          {sessionType === "serial" && (
            <>
              <Icon icon="lucide:ethernet-port" width={11} className="text-(--t-text-dim)" />
              <span
                title={serialLabel}
                onClick={handleCopyHost}
                className={`flex items-center px-1 text-(--t-text-dim) ${STATUS_STRIP_ITEM}`}
                style={{
                  maxWidth: 160,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  cursor: "pointer",
                }}
              >
                {copied ? t("terminal.statusBar.copiedBang") : serialLabel}
              </span>
              <StatusStripButton
                icon={isDisconnectedOrError ? "lucide:plug" : "lucide:unplug"}
                title={isDisconnectedOrError ? t("terminal.statusBar.serialReopen") : t("terminal.statusBar.serialClose")}
                color={isDisconnectedOrError ? "var(--t-status-error)" : "var(--t-text-dim)"}
                onClick={() =>
                  void (isDisconnectedOrError ? reconnect(sessionId) : closeSerialPort(sessionId))
                }
              />
              <StatusStripButton
                icon={serialAutoReconnect ? "lucide:refresh-cw" : "lucide:refresh-cw-off"}
                title={serialAutoReconnect ? t("terminal.statusBar.serialAutoReconnectOn") : t("terminal.statusBar.serialAutoReconnectOff")}
                color="var(--t-text-dim)"
                dimmed={!serialAutoReconnect}
                onClick={() => void setSerialAutoReconnect(sessionId, !serialAutoReconnect)}
              />
              <SerialLineControls
                sessionId={sessionId}
                lines={session?.serialLines}
                rtsFlowControlled={serialConfig?.flowControl === "rts-cts"}
                disabled={sessionStatus !== "connected"}
              />
            </>
          )}
        </div>

        {/* Right: uptime + dimensions + plugin widgets + metrics + ports chips */}
        <div
          className="flex items-center h-full"
          style={!isConnected ? { opacity: 0.35, pointerEvents: "none" } : undefined}
        >
          {statusBarContributions.map(({ key, node }) => (
            <Fragment key={key}>{node}</Fragment>
          ))}
          {uptime && (
            <span className="px-1.5 text-(--t-text-dim)" style={{ fontVariantNumeric: "tabular-nums" }}>
              {uptime}
            </span>
          )}
          {showDimensions && dimensions && (
            <span className="px-1.5 text-(--t-text-dim)" style={{ fontVariantNumeric: "tabular-nums" }}>
              {dimensions.cols}×{dimensions.rows}
            </span>
          )}
          {metrics && (
            <button
              onClick={() => metricsSectionId && toggleRightPanel(pluginPanelId(metricsSectionId))}
              className={`flex items-center gap-1.5 px-1.5 ${STATUS_STRIP_ITEM}`}
              style={{
                color: "var(--t-text-dim)",
                background: metricsIsActive ? "var(--t-bg-elevated)" : undefined,
              }}
              title={t("terminal.statusBar.systemMetricsTitle")}
            >
              <span
                className={highCpu && visible ? "cpu-alert-pulse" : undefined}
                style={{ color: cpuColor(metrics.cpu_percent), fontVariantNumeric: "tabular-nums" }}
              >
                {t("terminal.statusBar.cpu", { pct: metrics.cpu_percent.toFixed(0) })}
              </span>
              <span className="text-(--t-text-dim)">·</span>
              <span style={{ fontVariantNumeric: "tabular-nums" }}>
                {fmtMem(metrics.mem_used_kb)}/{fmtMem(metrics.mem_total_kb)}
              </span>
              {(metrics.net_rx_bytes_per_sec > 0 || metrics.net_tx_bytes_per_sec > 0) && (
                <>
                  <span className="text-(--t-text-dim)">·</span>
                  <span className="flex items-center gap-0.5" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Icon icon="lucide:arrow-down" width={9} />
                    {fmtNet(metrics.net_rx_bytes_per_sec)}
                  </span>
                  <span className="flex items-center gap-0.5" style={{ fontVariantNumeric: "tabular-nums" }}>
                    <Icon icon="lucide:arrow-up" width={9} />
                    {fmtNet(metrics.net_tx_bytes_per_sec)}
                  </span>
                </>
              )}
            </button>
          )}
          {sessionType === "ssh" && (
            <button
              onClick={() => toggleRightPanel("ports")}
              className={`flex items-center gap-1 px-1.5 ${STATUS_STRIP_ITEM}`}
              style={{
                color: "var(--t-text-dim)",
                background: portsIsActive
                  ? "var(--t-bg-elevated)"
                  : pulse
                  ? "var(--t-bg-card)"
                  : undefined,
              }}
              title={t("terminal.statusBar.activeTunnels", { count: activeTunnelCount })}
            >
              <Icon icon={PORT_FORWARDING_ICON} width={11} />
              {activeTunnelCount > 0 && <span>{activeTunnelCount}</span>}
              {pfState?.paused ? (
                <span className="flex items-center gap-1 text-(--t-status-warning)">
                  {activeTunnelCount > 0 && <span className="text-(--t-text-dim)">·</span>}
                  <Icon icon="lucide:pause" width={10} />
                  {t("terminal.ports.paused")}
                </span>
              ) : detectionLabel && <span>{activeTunnelCount > 0 && "· "}{detectionLabel}</span>}
            </button>
          )}
        </div>
      </StatusStrip>

      {ctxPos && <ContextMenu items={ctxItems} pos={ctxPos} onClose={closeCtx} direction="up" />}
    </>
  );
}
