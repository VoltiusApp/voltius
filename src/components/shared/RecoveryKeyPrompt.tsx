import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { SettingsDialog } from "@/components/settings/sections/shared";
import { RecoveryKeyToKeep } from "@/components/shared/SecretToKeep";
import { rememberRecoveryKey } from "@/services/recoveryKeyMemory";
import { useRecoveryKeyPrompt } from "@/stores/recoveryKeyPromptStore";

/** Mounted once: shows the recovery key wherever something asked for it to be saved or seen again. */
export function RecoveryKeyPromptHost() {
  const { t } = useTranslation();
  const shown = useRecoveryKeyPrompt((s) => s.shown);
  if (!shown) return null;
  const { accountId, key, email, answer } = shown;
  if (!key) {
    return (
      <ConfirmModal title={t("layout.recoveryKey.title")} message={t("layout.recoveryKey.unreadable")}
        confirmLabel={t("layout.recoveryKey.continueAnyway")} onConfirm={() => answer(true)} onCancel={() => answer(false)} />
    );
  }
  return (
    <SettingsDialog title={t("layout.recoveryKey.title")} onClose={() => answer(false)}>
      {email && <p className="mb-1 text-xs font-medium text-(--t-text-primary)">{email}</p>}
      <p className="mb-3 text-xs leading-relaxed text-(--t-text-dim)">{t("layout.recoveryKey.body")}</p>
      <RecoveryKeyToKeep recoveryKey={key} onDone={() => { rememberRecoveryKey(accountId, "saved"); answer(true); }} />
    </SettingsDialog>
  );
}
