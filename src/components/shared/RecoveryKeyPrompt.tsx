import { useTranslation } from "react-i18next";
import { SettingsDialog } from "@/components/settings/sections/shared";
import { RecoveryKeyToKeep } from "@/components/shared/SecretToKeep";
import { rememberRecoveryKey } from "@/services/recoveryKeyMemory";
import { useRecoveryKeyPrompt } from "@/stores/recoveryKeyPromptStore";

/** Mounted once: shows the recovery key wherever something asked for it to be saved or seen again. */
export function RecoveryKeyPromptHost() {
  const { t } = useTranslation();
  const shown = useRecoveryKeyPrompt((s) => s.shown);
  if (!shown) return null;
  return (
    <SettingsDialog title={t("layout.recoveryKey.title")} onClose={() => shown.answer(false)}>
      <p className="mb-3 text-xs leading-relaxed text-(--t-text-dim)">{t("layout.recoveryKey.body")}</p>
      <RecoveryKeyToKeep recoveryKey={shown.key} onDone={() => { rememberRecoveryKey(shown.accountId, "saved"); shown.answer(true); }} />
    </SettingsDialog>
  );
}
