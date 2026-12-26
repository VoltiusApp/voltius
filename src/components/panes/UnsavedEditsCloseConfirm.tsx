import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { closeSessionTabs } from "@/services/closeSession";
import { useUnsavedCloseStore } from "@/stores/unsavedCloseStore";

export function UnsavedEditsCloseConfirm() {
  const { t } = useTranslation();
  const { pending, clear } = useUnsavedCloseStore();
  if (!pending) return null;
  return (
    <ConfirmModal
      tone="warning"
      icon="lucide:triangle-alert"
      title={t("fileTransfer.editor.tabStrip.discardTitle")}
      message={t("panes.editor.unsaved")}
      confirmLabel={t("fileTransfer.editor.tabStrip.discard")}
      onCancel={clear}
      onConfirm={() => {
        clear();
        closeSessionTabs(pending, { force: true });
      }}
    />
  );
}
