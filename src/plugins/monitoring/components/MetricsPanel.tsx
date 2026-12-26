import type { FC } from "react";
import type { PluginAPI } from "@/plugins/api";
import { StatusDot, useActiveSession, useT } from "@voltius/ui";
import type { HostMetricsHub } from "../hostMetricsHub";
import { useHostMetrics } from "../useHostMetrics";
import { MetricCard } from "./MetricCard";
import { DiskSection } from "./DiskSection";
import { SystemInfoSection } from "./SystemInfoSection";
import { isRawTerminalSession } from "@/plugins/sessionTargets";

/** Android can't read host metrics (/proc is restricted) — only remote (SSH). No
 *  host platform primitive is exposed to plugins, so this checks the WebView UA
 *  directly; it is UX gating only, same as the host's own useIsAndroid. */
function isAndroidPlatform(): boolean {
  return typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n}B/s`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB/s`;
  return `${(n / 1024 / 1024).toFixed(1)}MB/s`;
}

function fmtMem(kb: number): string {
  if (kb < 1024 * 1024) return `${(kb / 1024).toFixed(0)}MB`;
  return `${(kb / 1024 / 1024).toFixed(1)}GB`;
}

export function createMetricsPanel(api: PluginAPI, hub: HostMetricsHub): FC {
  return function MetricsPanel() {
    const t = useT(api);
    const activeSession = useActiveSession(api);
    const isAndroid = isAndroidPlatform();
    const localUnsupported = isAndroid && !!activeSession && activeSession.type !== "ssh";

    const { snap, disks, disksLoading, cpuH, memH, rxH, txH } = useHostMetrics(
      hub,
      activeSession ?? undefined,
      { localUnsupported },
    );

    if (!activeSession || activeSession.status !== "connected") {
      return (
        <div className="flex items-center justify-center h-full opacity-40">
          <p className="text-sm text-(--t-text-muted)">{t("noActiveSession")}</p>
        </div>
      );
    }

    if (localUnsupported) {
      return (
        <div className="flex h-full items-center justify-center px-6 text-center">
          <p className="max-w-[240px] text-2xs leading-4 text-(--t-text-muted)">
            {t("androidUnavailable")}
          </p>
        </div>
      );
    }

    return (
      <div className="flex flex-col h-full overflow-y-auto">
        {/* Host badge */}
        <div className="flex items-center gap-2 px-4 py-2 border-b border-(--t-border) shrink-0">
          <StatusDot tone="connected" size="sm" />
          <span className="text-2xs text-(--t-text-muted) truncate">
            {activeSession.connectionName}
          </span>
        </div>

        {isRawTerminalSession(activeSession) ? (
          <div className="px-4 py-3 border-b border-(--t-border) text-2xs text-(--t-text-dim)">
            {t(activeSession.type === "serial" ? "serialUnavailable" : "telnetUnavailable")}
          </div>
        ) : (
          <>
            <MetricCard
              label={t("cpu")}
              value={snap ? `${snap.cpu_percent.toFixed(1)}%` : "—"}
              color="#ef4444"
              history={cpuH}
            />
            <MetricCard
              label={t("memory")}
              value={
                snap
                  ? `${fmtMem(snap.mem_used_kb)} / ${fmtMem(snap.mem_total_kb)}`
                  : "—"
              }
              color="#22c55e"
              history={memH}
            />
            <MetricCard
              label={t("netRx")}
              value={fmtBytes(snap?.net_rx_bytes_per_sec ?? 0)}
              color="#3b82f6"
              history={rxH}
            />
            <MetricCard
              label={t("netTx")}
              value={fmtBytes(snap?.net_tx_bytes_per_sec ?? 0)}
              color="#f59e0b"
              history={txH}
            />

            {(disksLoading || disks.length > 0) && (
              <DiskSection disks={disks} loading={disksLoading} t={t} />
            )}
          </>
        )}
        <SystemInfoSection hub={hub} session={activeSession} t={t} />
      </div>
    );
  };
}
