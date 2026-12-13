import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { formatSize } from "@/components/filetransfer/SFTPTypes";

export function ShareConfirmSheet({ bytes, onShare, onClose }: { bytes: number; onShare: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <BottomSheet title={t("mobile.share.largeTitle", { size: formatSize(bytes) })} onClose={onClose}>
      <div className="px-3 pt-1 pb-2 text-sm text-(--t-text-dim)">{t("mobile.share.largeBody")}</div>
      <button data-share-confirm-go className="w-full flex items-center gap-3 px-3 py-3.5 rounded-xl text-(--t-text-primary)" onClick={onShare}>
        <Icon icon="lucide:share-2" width={18} /><span className="text-sm font-medium">{t("mobile.share.action")}</span>
      </button>
      <button className="w-full px-3 py-3.5 rounded-xl text-sm text-(--t-text-dim)" onClick={onClose}>{t("common.action.cancel")}</button>
    </BottomSheet>
  );
}
