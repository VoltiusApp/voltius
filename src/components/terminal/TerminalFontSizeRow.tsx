import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useThemeStore } from "@/stores/themeStore";
import { useTerminalFontSize } from "@/components/settings/sections/TerminalFontSizeSection";
import { useEditableNumber } from "@/components/settings/sections/StepperCard";
import { primaryFamily } from "@/utils/systemFonts";

const ICON_BUTTON = "rounded-md flex items-center justify-center transition-colors hover:text-(--t-text-primary) hover:bg-(--t-bg-card-hover) disabled:opacity-40 disabled:pointer-events-none";
const STEP_BUTTON = `${ICON_BUTTON} size-7 text-(--t-text-muted)`;

export function TerminalFontSizeRow() {
  const { t } = useTranslation();
  const size = useTerminalFontSize();
  const family = useThemeStore((s) => primaryFamily(s.getActiveTheme().terminalFontFamily));
  const edit = useEditableNumber(size.value, size.min, size.max, size.set);
  const label = (key: string) => t(`settings.appearance.terminalFontSize.${key}`);
  const step = (by: number) => size.set(edit.clamp(size.value + by));

  return (
    <div className="flex items-center justify-between gap-2 px-4 py-3 shrink-0 border-b border-b-(--t-border)">
      <div className="flex items-center gap-3 min-w-0">
        <Icon icon="lucide:type" width={15} className="shrink-0 text-(--t-text-muted)" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-(--t-text-primary)">{t("terminal.rightPanel.font")}</p>
          <p className="text-xs truncate text-(--t-text-muted)">{family}</p>
        </div>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {size.dirty && (
          <button type="button" onClick={size.reset} title={label("resetTitle")} aria-label={label("resetTitle")} className={`${ICON_BUTTON} size-6 text-(--t-text-dim)`}>
            <Icon icon="lucide:rotate-ccw" width={12} />
          </button>
        )}
        <div className="flex items-center rounded-lg border border-(--t-border) bg-(--t-bg-input)">
          <button type="button" onClick={() => step(-1)} disabled={size.value <= size.min} title={label("zoomOut")} aria-label={label("zoomOut")} className={STEP_BUTTON}>
            <Icon icon="lucide:minus" width={13} />
          </button>
          {edit.editing ? (
            <input
              {...edit.inputProps}
              aria-label={label("title")}
              className="w-11 text-center text-xs font-semibold tabular-nums bg-transparent text-(--t-text-primary) outline-hidden [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            />
          ) : (
            <button type="button" onClick={edit.start} title={label("clickHint")} className="min-w-11 px-1 text-xs font-semibold tabular-nums text-(--t-text-primary) cursor-text">
              {size.value}px
            </button>
          )}
          <button type="button" onClick={() => step(1)} disabled={size.value >= size.max} title={label("zoomIn")} aria-label={label("zoomIn")} className={STEP_BUTTON}>
            <Icon icon="lucide:plus" width={13} />
          </button>
        </div>
      </div>
    </div>
  );
}
