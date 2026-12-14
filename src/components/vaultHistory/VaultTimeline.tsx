import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { VaultVersion } from "@/services/vaultHistory/api";
import { tint } from "@/components/shared/selectableChip";
import { formatDate } from "@/utils/localeFormat";
import { localDayKey, timelineDays, versionDay, versionTime } from "./presentation";

const DAY_HEADING: Intl.DateTimeFormatOptions = { weekday: "long", month: "short", day: "numeric" };
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** 30 day bars (height = versions that day) above the selected day's versions as chips. */
export function VaultTimeline({ versions, selectedId, onSelect }: {
  versions: VaultVersion[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const days = useMemo(() => timelineDays(versions), [versions]);
  const selected = versions.find((v) => v.id === selectedId);
  const selectedDay = days.find((d) => selected && d.key === localDayKey(new Date(selected.capturedAt)));
  const max = Math.max(1, ...days.map((d) => d.versions.length));

  return (
    <div className="px-5 pt-4 pb-3 border-b border-(--t-border)">
      <div className="flex items-end gap-[3px] h-14">
        {days.map((d) => {
          const n = d.versions.length;
          const active = d === selectedDay;
          return (
            <button
              key={d.key}
              data-day={d.key}
              disabled={!n}
              title={`${versionDay(d.date)} · ${t("shared.vaultHistory.versions", { count: n })}`}
              onClick={() => onSelect(d.versions[n - 1].id)}
              className="flex-1 rounded-sm transition-colors"
              style={{
                height: `${n ? 18 + (n / max) * 82 : 8}%`,
                background: active ? "var(--t-accent)" : n ? "var(--t-text-dim)" : "var(--t-border)",
                opacity: active || !n ? 1 : 0.45,
              }}
            />
          );
        })}
      </div>
      <div className="flex justify-between mt-1.5 text-[11px] text-(--t-text-dim)">
        <span>{versionDay(days[0].date)}</span>
        <span>{t("shared.vaultHistory.today")}</span>
      </div>
      {selectedDay && (
        <div className="flex flex-wrap items-center gap-1.5 mt-3">
          <span className="text-xs text-(--t-text-secondary) mr-1">{capitalize(formatDate(selectedDay.date, DAY_HEADING))}</span>
          {selectedDay.versions.map((v) => {
            const active = v.id === selectedId;
            return (
              <button
                key={v.id}
                data-version-id={v.id}
                onClick={() => onSelect(v.id)}
                className="text-xs px-2.5 py-1 rounded-md border"
                style={active
                  ? { borderColor: "var(--t-accent)", color: "var(--t-accent)", background: tint("var(--t-accent)", 12) }
                  : { borderColor: "var(--t-border)", color: "var(--t-text-muted)" }}
              >
                {versionTime(v.capturedAt)}
                {v.reason === "pre_restore" && (
                  <span className="ml-1.5 text-[10px] opacity-80">{t("shared.vaultHistory.beforeRestore")}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
