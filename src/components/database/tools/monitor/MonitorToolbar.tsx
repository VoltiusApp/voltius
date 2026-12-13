import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  MONITOR_INTERVALS, formatDuration, type MonitorInterval, type MonitorPrefs, type MonitorSummary, type MonitorView,
} from "@/lib/database/monitorModel";
import { Pills, type PillOption } from "@/components/shared/Pills";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { FormSelect } from "@/components/shared/FormSelect";
import { StatusDot } from "@/components/shared/StatusDot";
import { Toggle } from "@/components/shared/Toggle";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import MobileFilterBar from "@/components/mobile/MobileFilterBar";
import { MobileSegmentedButtons } from "@/components/mobile/MobileSegmentedButtons";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { SheetActionRow } from "@/components/mobile/sheets/SheetActionRow";
import type { StatusTone } from "@/utils/statusTone";
import { formatNumber, formatTime } from "@/utils/localeFormat";
import { IconOnlyButton } from "../../shared/IconOnlyButton";
import { SMALL_BUTTON } from "../shared/ToolFrame";
import { M } from "./monitorParts";
import { reasonTitle } from "@/components/shared/greyed";

export interface ToolbarProps {
  prefs: MonitorPrefs;
  counts: Record<MonitorView, number>;
  summary: MonitorSummary;
  updatedAt: number | null;
  loading: boolean;
  refreshBlocked: string | null;
  onChange: (change: Partial<MonitorPrefs>) => void;
  onRefresh: () => void;
}

const viewOptions = (t: TFunction, counts: Record<MonitorView, number>): PillOption<MonitorView>[] => [
  { value: "sessions", label: t(`${M}.view.sessions`, { n: formatNumber(counts.sessions) }), icon: "lucide:users" },
  { value: "locks", label: t(`${M}.view.locks`, { n: formatNumber(counts.locks) }), icon: "lucide:lock" },
];

const intervalLabel = (t: TFunction, seconds: MonitorInterval) =>
  (seconds ? t(`${M}.interval.every`, { duration: formatDuration(seconds * 1000) }) : t(`${M}.interval.off`));

const updatedText = (t: TFunction, at: number | null) => (at === null ? undefined : t(`${M}.updated`, { time: formatTime(at) }));

const SUMMARY: { key: keyof Omit<MonitorSummary, "total">; tone: StatusTone }[] = [
  { key: "active", tone: "connected" },
  { key: "idle", tone: "idle" },
  { key: "waiting", tone: "warning" },
  { key: "blocked", tone: "error" },
];

function Summary({ summary }: { summary: MonitorSummary }) {
  const { t } = useTranslation();
  return (
    <>
      {SUMMARY.map(({ key, tone }) => (
        <span
          key={key}
          data-monitor-summary={key}
          className={`inline-flex items-center gap-1.5 text-xs tabular-nums whitespace-nowrap text-(--t-text-secondary) ${summary[key] ? "" : "opacity-60"}`}
        >
          <StatusDot tone={tone} size="sm" />
          {t(`${M}.summary.${key}`, { count: summary[key], n: formatNumber(summary[key]) })}
        </span>
      ))}
    </>
  );
}

function Updated({ at, className = "" }: { at: number | null; className?: string }) {
  const { t } = useTranslation();
  if (at === null) return null;
  return <span data-monitor-updated className={`text-xs tabular-nums whitespace-nowrap text-(--t-text-dim) ${className}`}>{updatedText(t, at)}</span>;
}

/** `showReason` writes why it is greyed under the label, for touch where a tooltip never shows. */
function HideIdle({ prefs, onChange, className, showReason }: Pick<ToolbarProps, "prefs" | "onChange"> & { className: string; showReason?: boolean }) {
  const { t } = useTranslation();
  const reason = prefs.view === "locks" ? t(`${M}.hideIdleSessionsOnly`) : null;
  return (
    <label data-monitor-hide-idle aria-disabled={!!reason || undefined} {...reasonTitle(reason)} className={`flex items-center gap-2 ${className}`}>
      <Toggle checked={prefs.hideIdle} disabled={!!reason} aria-label={t(`${M}.hideIdle`)} onChange={(hideIdle) => onChange({ hideIdle })} />
      <span className={`min-w-0 ${reason ? "opacity-50" : ""}`}>
        {t(`${M}.hideIdle`)}
        {showReason && reason && <span className="block text-xs font-normal text-(--t-text-dim)">{reason}</span>}
      </span>
    </label>
  );
}

export function DesktopToolbar(p: ToolbarProps) {
  const { t } = useTranslation();
  const { prefs, onChange } = p;
  return (
    <div data-monitor-toolbar className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
      <Pills labelled value={prefs.view} onChange={(view) => onChange({ view })} options={viewOptions(t, p.counts)} />
      <FilterInput value={prefs.filter} onChange={(filter) => onChange({ filter })} placeholder={t(`${M}.filter`)} width={200} />
      <HideIdle prefs={prefs} onChange={onChange} className="shrink-0 text-xs text-(--t-text-secondary)" />
      <div className="flex items-center gap-2 ml-auto shrink-0">
        <Updated at={p.updatedAt} />
        <FormSelect
          compact
          className="shrink-0 w-32"
          ariaLabel={t(`${M}.interval.label`)}
          title={t(`${M}.interval.label`)}
          value={String(prefs.interval)}
          options={MONITOR_INTERVALS.map((n) => ({ value: String(n), label: intervalLabel(t, n) }))}
          onChange={(v) => onChange({ interval: Number(v) as MonitorInterval })}
        />
        <ToolbarButton
          data-monitor-refresh
          icon="lucide:refresh-cw"
          iconSize={14}
          label={t(`${M}.refresh`)}
          {...reasonTitle(p.refreshBlocked, t(`${M}.refreshTip`))}
          aria-disabled={!!p.refreshBlocked || undefined}
          aria-busy={p.loading || undefined}
          className={SMALL_BUTTON}
          onClick={p.onRefresh}
        />
      </div>
      <div data-monitor-status className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
        <Summary summary={p.summary} />
      </div>
    </div>
  );
}

export function MobileToolbar({ onOptions, ...p }: ToolbarProps & { onOptions: () => void }) {
  const { t } = useTranslation();
  const { prefs, onChange } = p;
  return (
    <div data-monitor-toolbar className="shrink-0">
      <div className="px-4 pt-3 pb-2">
        <MobileSegmentedButtons<MonitorView>
          label={t(`${M}.view.label`)}
          attr="monitor-view"
          value={prefs.view}
          onChange={(view) => onChange({ view })}
          options={viewOptions(t, p.counts)}
        />
      </div>
      <MobileFilterBar
        attr="monitor-filter"
        value={prefs.filter}
        onChange={(filter) => onChange({ filter })}
        placeholder={t(`${M}.filter`)}
        inset="px-4 pb-2"
        trailing={(
          <IconOnlyButton
            data-monitor-options=""
            icon="lucide:sliders-horizontal"
            size={20}
            label={t(`${M}.options`)}
            aria-haspopup="dialog"
            className="w-10 h-10 -mr-2 rounded-full text-(--t-text-secondary)"
            onClick={onOptions}
          />
        )}
      />
      <div data-monitor-status className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2">
        <Summary summary={p.summary} />
        <Updated at={p.updatedAt} className="ml-auto" />
      </div>
    </div>
  );
}

export function MonitorOptionsSheet({ prefs, updatedAt, refreshBlocked, onChange, onRefresh, onClose }: Pick<
  ToolbarProps, "prefs" | "updatedAt" | "refreshBlocked" | "onChange" | "onRefresh"
> & { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <BottomSheet title={t(`${M}.options`)} onClose={onClose}>
      <div data-monitor-options-sheet className="flex flex-col">
        <p className="px-3 pt-1 pb-1 text-xs font-semibold text-(--t-text-secondary)">{t(`${M}.interval.label`)}</p>
        {MONITOR_INTERVALS.map((n) => (
          <SheetActionRow
            key={n}
            attr="monitor-interval"
            it={{ icon: n === prefs.interval ? "lucide:circle-check" : "lucide:circle", label: intervalLabel(t, n), slug: String(n), onTap: () => onChange({ interval: n }) }}
          />
        ))}
        <HideIdle showReason prefs={prefs} onChange={onChange} className="flex-row-reverse justify-between px-3 py-3.5 text-sm font-medium text-(--t-text-primary)" />
        <SheetActionRow
          attr="monitor-refresh"
          it={{
            icon: "lucide:refresh-cw",
            label: t(`${M}.refresh`),
            slug: "refresh",
            disabledReason: refreshBlocked ?? undefined,
            hint: updatedText(t, updatedAt),
            onTap: () => {
              onRefresh();
              onClose();
            },
          }}
        />
      </div>
    </BottomSheet>
  );
}
