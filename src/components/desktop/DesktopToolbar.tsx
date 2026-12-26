import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { Pills, type PillOption } from "@/components/shared/Pills";
import type { DesktopScale } from "@/services/remoteDesktop";
import { FILES_ANCHOR } from "@/lib/desktop/remoteFiles";
import { reasonTitle } from "@/components/shared/greyed";

export function DesktopToolbar({
  compact, superKey, files, scale, canResize, viewOnly, fullscreen, keyboardOpen, onKeyboard, onScale, onViewOnly, onCtrlAltDel, onSuper, onFullscreen, onDisconnect,
}: {
  compact: boolean;
  superKey: boolean;
  files: { count: number; reason: string | undefined; open: boolean; onToggle: () => void; tray: ReactNode };
  scale: DesktopScale;
  canResize: boolean;
  viewOnly: boolean;
  fullscreen: boolean;
  keyboardOpen: boolean;
  onKeyboard: () => void;
  onScale: (scale: DesktopScale) => void;
  onViewOnly: (viewOnly: boolean) => void;
  onCtrlAltDel: () => void;
  onSuper: () => void;
  onFullscreen: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useTranslation();
  const scales: PillOption<DesktopScale>[] = [
    { value: "fit", label: t("desktop.toolbar.scaleFitShort"), title: t("desktop.toolbar.scaleFit"), icon: "lucide:shrink" },
    { value: "actual", label: "1:1", title: t("desktop.toolbar.scaleActual"), icon: "lucide:ratio" },
  ];
  const gap = compact ? "gap-1.5" : "gap-2";
  if (canResize) {
    scales.push({ value: "remote", label: t("desktop.toolbar.scaleRemoteShort"), title: t("desktop.toolbar.scaleRemoteTip"), icon: "lucide:scaling", disabled: viewOnly });
  }
  return (
    <div className={`flex items-center ${gap} px-2 py-2 shrink-0 border-b border-b-(--t-border) bg-(--t-bg-card) ${compact ? "overflow-x-auto scrollbar-none" : ""}`}>
      {compact && (
        <ToolbarButton
          compact
          pressed={keyboardOpen}
          icon="lucide:keyboard"
          iconSize={18}
          label={t("desktop.toolbar.keyboard")}
          title={t("desktop.toolbar.keyboardTip")}
          disabled={viewOnly}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onKeyboard}
        />
      )}
      <ToolbarButton
        compact={compact}
        icon="lucide:lock-keyhole"
        iconSize={18}
        label={t("desktop.toolbar.ctrlAltDel")}
        title={t("desktop.toolbar.ctrlAltDelTip")}
        disabled={viewOnly}
        onClick={onCtrlAltDel}
      />
      {superKey && (
        <ToolbarButton
          compact
          icon="lucide:command"
          iconSize={18}
          label={t("desktop.toolbar.superKey")}
          title={t("desktop.toolbar.superKeyTip")}
          disabled={viewOnly}
          onClick={onSuper}
        />
      )}
      <div className="relative" {...{ [FILES_ANCHOR]: "" }}>
        <ToolbarButton
          compact={compact}
          pressed={files.open}
          icon="lucide:files"
          iconSize={18}
          label={t("desktop.toolbar.files")}
          {...reasonTitle(files.reason, t("desktop.toolbar.filesTip"))}
          disabled={!!files.reason}
          onClick={files.onToggle}
        >
          {files.count > 0 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[1.1rem] h-[1.1rem] px-1 inline-flex items-center justify-center rounded-full text-3xs font-bold tabular-nums leading-none bg-(--t-accent) text-(--t-on-accent)">
              {files.count}
            </span>
          )}
        </ToolbarButton>
        {files.open && files.tray}
      </div>
      <div className={`ml-auto flex items-center shrink-0 ${gap}`}>
        <Pills value={scale} onChange={onScale} options={scales} labelled={!compact} />
        <ToolbarButton
          compact
          pressed={viewOnly}
          icon="lucide:eye"
          iconSize={18}
          label={t("desktop.toolbar.viewOnly")}
          title={t("desktop.toolbar.viewOnlyTip")}
          onClick={() => onViewOnly(!viewOnly)}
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
