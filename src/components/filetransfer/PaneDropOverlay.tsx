import { useTranslation } from "react-i18next";
import { DropOverlay } from "@/components/shared/DropOverlay";

export function PaneDropOverlay() {
  const { t } = useTranslation();
  return <DropOverlay label={t("fileTransfer.pane.dropToTransfer")} />;
}
