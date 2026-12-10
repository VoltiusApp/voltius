import { useTranslation } from "react-i18next";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { Pills } from "@/components/shared/Pills";

export type DesktopScale = "fit" | "actual";

export function DesktopToolbar({ compact, scale, fullscreen, onScale, onCtrlAltDel, onSuper, onFullscreen, onDisconnect }: {
  compact: boolean;
  scale: DesktopScale;
  fullscreen: boolean;
  onScale: (scale: DesktopScale) => void;
  onCtrlAltDel: () => void;
  onSuper: () => void;
  onFullscreen: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 px-2 py-2 shrink-0 border-b border-b-(--t-border) bg-(--t-bg-card)">
      <ToolbarButton
        compact={compact}
        icon="lucide:keyboard"
        iconSize={18}
        label={t("desktop.toolbar.ctrlAltDel")}
        title={t("desktop.toolbar.ctrlAltDelTip")}
        onClick={onCtrlAltDel}
      />
      <ToolbarButton
        compact
        icon="lucide:command"
        iconSize={18}
        label={t("desktop.toolbar.superKey")}
        title={t("desktop.toolbar.superKeyTip")}
        onClick={onSuper}
      />
      <div className="ml-auto flex items-center gap-2">
        <Pills
          value={scale}
          onChange={onScale}
          options={[
            { value: "fit", label: t("desktop.toolbar.scaleFit"), title: t("desktop.toolbar.scaleFit"), icon: "lucide:shrink" },
            { value: "actual", label: t("desktop.toolbar.scaleActual"), title: t("desktop.toolbar.scaleActual"), icon: "lucide:ratio" },
          ]}
        />
        <ToolbarButton
          compact
          pressed={fullscreen}
          icon={fullscreen ? "lucide:minimize" : "lucide:maximize"}
          iconSize={18}
          label={t(fullscreen ? "desktop.toolbar.exitFullscreen" : "desktop.toolbar.fullscreen")}
          onClick={onFullscreen}
        />
        <ToolbarButton
          compact={compact}
          icon="lucide:unplug"
          iconSize={18}
          label={t("common.action.disconnect")}
          onClick={onDisconnect}
        />
      </div>
    </div>
  );
}
