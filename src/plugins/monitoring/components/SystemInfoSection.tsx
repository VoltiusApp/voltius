import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import type { PluginAPI, PluginSession } from "@/plugins/api";
import { systemInfoKey, type HostMetricsHub } from "../hostMetricsHub";
import type { SystemInfo } from "../types";

function fmtMem(kb: number): string {
  if (kb >= 1024 * 1024) return `${(kb / 1024 / 1024).toFixed(0)} GB`;
  return `${(kb / 1024).toFixed(0)} MB`;
}

function stripCpuFreq(brand: string): string {
  return brand.replace(/@\s*[\d.]+\s*GHz/i, "").trim();
}

function Row({ icon, label, value }: { icon: string; label: string; value: string }) {
  return (
    <div className="flex items-start gap-2 py-1.5">
      <Icon icon={icon} width={13} className="text-(--t-text-dim) mt-0.5 shrink-0" />
      <span className="text-2xs text-(--t-text-muted) w-16 shrink-0">{label}</span>
      <span className="text-2xs text-(--t-text-primary) leading-snug wrap-break-word min-w-0">{value}</span>
    </div>
  );
}

export function SystemInfoSection({
  hub,
  session,
  defaultExpanded = false,
  t,
}: {
  hub: HostMetricsHub;
  session: PluginSession;
  defaultExpanded?: boolean;
  t: PluginAPI["i18n"]["t"];
}) {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const infoKey = systemInfoKey(session);

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    hub
      .systemInfo(session)
      .then((nextInfo) => {
        if (!cancelled) setInfo(nextInfo);
      })
      .catch(() => {
        if (!cancelled) setInfo(null);
      });

    return () => {
      cancelled = true;
    };
  }, [hub, infoKey]);

  return (
    <div className="border-t border-(--t-border) shrink-0">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-4 py-2.5 transition-colors"
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--t-bg-elevated)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <div className="flex items-center gap-2">
          <Icon icon="lucide:cpu" width={13} className="text-(--t-text-muted)" />
          <span className="text-2xs font-medium text-(--t-text-muted) uppercase section-label tracking-wide">
            {t("systemInfo")}
          </span>
        </div>
        <Icon
          icon={expanded ? "lucide:chevron-up" : "lucide:chevron-down"}
          width={12}
          className="text-(--t-text-dim)"
        />
      </button>

      {expanded && (
        <div className="px-4 pb-3">
          {!info ? (
            <p className="text-2xs text-(--t-text-dim) py-1">{t("loading")}</p>
          ) : (
            <>
              {info.cpu_brand && (
                <Row icon="lucide:cpu" label={t("cpu")} value={stripCpuFreq(info.cpu_brand)} />
              )}
              {(info.cpu_cores_physical > 0 || info.cpu_cores_logical > 0) && (
                <Row
                  icon="lucide:layers"
                  label={t("cores")}
                  value={`${info.cpu_cores_physical}P / ${info.cpu_cores_logical}L`}
                />
              )}
              {info.arch && (
                <Row icon="lucide:cpu" label={t("arch")} value={info.arch} />
              )}
              {info.mem_total_kb > 0 && (
                <Row icon="lucide:memory-stick" label={t("memory")} value={fmtMem(info.mem_total_kb)} />
              )}
              {info.gpus.length > 0 && (
                <Row
                  icon="lucide:monitor"
                  label={info.gpus.length > 1 ? t("gpus") : t("gpu")}
                  value={info.gpus.join(", ")}
                />
              )}
              {info.host_name && (
                <Row icon="lucide:server" label={t("host")} value={info.host_name} />
              )}
              {info.os_name && (
                <Row
                  icon="lucide:terminal"
                  label={t("os")}
                  value={`${info.os_name}${info.os_version ? ` ${info.os_version}` : ""}`}
                />
              )}
              {info.kernel_version && (
                <Row icon="lucide:layers-2" label={t("kernel")} value={info.kernel_version} />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
