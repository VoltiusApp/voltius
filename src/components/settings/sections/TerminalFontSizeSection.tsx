import { useTranslation } from "react-i18next";
import { MAX_TERMINAL_FONT_SIZE, MIN_TERMINAL_FONT_SIZE, useUIStore } from "@/stores/uiStore";
import { useThemeStore } from "@/stores/themeStore";
import StepperCard from "./StepperCard";
import { useSettingState } from "@/components/settings/registry/useSettingState";
import { mobileKey } from "@/components/settings/settingsMobileCore";
import { useIsMobile } from "@/utils/platform";

export function useTerminalFontSize() {
  const set = useUIStore((s) => s.setTerminalFontSize);
  const setting = useSettingState("appearance.terminalFontSize");
  const themeFontSize = useThemeStore((s) => s.getActiveTheme().terminalFontSize);
  return {
    value: (setting.value as number | null) ?? themeFontSize,
    set,
    reset: setting.reset,
    dirty: setting.dirty,
    min: MIN_TERMINAL_FONT_SIZE,
    max: MAX_TERMINAL_FONT_SIZE,
  };
}

export default function TerminalFontSizeSection() {
  const { t } = useTranslation();
  const size = useTerminalFontSize();
  const isMobile = useIsMobile();

  return (
    <StepperCard
      title={t("settings.appearance.terminalFontSize.title")}
      desc={t("settings.appearance.terminalFontSize.desc")}
      value={size.value}
      unit="px"
      min={size.min}
      max={size.max}
      step={1}
      onChange={size.set}
      onReset={size.reset}
      dirty={size.dirty}
      labels={{
        clickHint: t(mobileKey("settings.appearance.terminalFontSize.clickHint", isMobile)),
        zoomOut: t("settings.appearance.terminalFontSize.zoomOut"),
        zoomIn: t("settings.appearance.terminalFontSize.zoomIn"),
        resetTitle: t("settings.appearance.terminalFontSize.resetTitle"),
        reset: t("settings.appearance.terminalFontSize.reset"),
      }}
    />
  );
}
