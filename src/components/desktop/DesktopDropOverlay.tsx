import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { DropOverlay } from "@/components/shared/DropOverlay";

export interface DropMarker { left: number; top: number }

interface OverlayProps { reason?: string; marker: DropMarker | null; count: number | null }

export function DesktopDropOverlay({ reason, marker, count }: OverlayProps) {
  const { t } = useTranslation();
  return (
    <>
      <DropOverlay label={reason ?? t("desktop.files.dropToPaste")} align="top" disabled={!!reason} />
      {!reason && marker && (
        <div className="absolute z-30 pointer-events-none" style={{ left: marker.left, top: marker.top }}>
          <div className="-translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full border-2 border-(--t-accent) bg-[color-mix(in_srgb,var(--t-accent)_25%,transparent)]" />
          {count !== null && <div className="mt-1 -translate-x-1/2 flex items-center gap-1.5 px-2 py-1 rounded-md text-xs bg-(--t-bg-card) border border-(--t-border) text-(--t-text-primary) whitespace-nowrap shadow">
            <Icon icon="lucide:file" width={12} /> {t("desktop.files.folderFiles", { count })}
          </div>}
        </div>
      )}
    </>
  );
}
