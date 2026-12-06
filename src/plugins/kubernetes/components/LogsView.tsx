import { Icon } from "@voltius/ui";
import type { PluginAPI } from "@/plugins/api";
import type { KubernetesPodRef } from "@/types";
import { useFollowScroll, usePodLogs } from "../hooks";
import type { T } from "../view";

export function logsTitle(t: T, target: KubernetesPodRef, previous: boolean): string {
  return t(previous ? "previousLogsFor" : "logsFor", { pod: target.pod, container: target.container });
}

export function LogLines({ api, sessionId, target, previous, enabled = true, t, className }: {
  api: PluginAPI;
  sessionId: string;
  target: KubernetesPodRef;
  previous: boolean;
  enabled?: boolean;
  t: T;
  className: string;
}) {
  const { lines, ended } = usePodLogs(api, sessionId, target, previous, enabled);
  const { ref, onScroll } = useFollowScroll<HTMLDivElement>(lines);
  return (
    <div ref={ref} onScroll={onScroll} className={`flex-1 min-h-0 overflow-y-auto font-mono select-text whitespace-pre-wrap break-all ${className}`}>
      {lines.length === 0 && !ended && <p className="text-(--t-text-muted) opacity-60 mt-2">{t("logsWaiting")}</p>}
      {lines.map((l) => (
        <div key={l.id} className={l.err ? "text-(--t-status-warning)" : "text-(--t-text-primary)"}>{l.text}</div>
      ))}
      {ended && (
        <p className="mt-2 text-(--t-text-muted)">{ended === "ended" ? t("logsEnded") : t("failed", { error: ended.error })}</p>
      )}
    </div>
  );
}

export function LogsView({ api, sessionId, target, previous, onBack, t }: {
  api: PluginAPI;
  sessionId: string;
  target: KubernetesPodRef;
  previous: boolean;
  onBack: () => void;
  t: T;
}) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-2 py-1.5 border-b border-(--t-border) shrink-0">
        <button
          onClick={onBack}
          title={t("back")}
          aria-label={t("back")}
          className="p-1 rounded-sm hover:bg-(--t-bg-hover) text-(--t-text-muted)"
        >
          <Icon icon="lucide:arrow-left" width={14} />
        </button>
        <span className="flex-1 truncate text-[11px] font-mono text-(--t-text-primary)">{logsTitle(t, target, previous)}</span>
      </div>
      <LogLines api={api} sessionId={sessionId} target={target} previous={previous} t={t} className="text-[10px] leading-4 px-2 py-1" />
    </div>
  );
}
