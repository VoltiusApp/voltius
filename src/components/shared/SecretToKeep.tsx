import { useTranslation } from "react-i18next";
import { useCopyText } from "@/hooks/useCopyText";
import { saveTextFile } from "@/services/saveFile";

/** A secret shown so it can be kept: copy, save to a file, then confirm. */
export function SecretToKeep({ lines, text, fileName, large = false, doneLabel, onDone }: {
  lines: string[];
  text: string;
  fileName: string;
  large?: boolean;
  doneLabel: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyText();
  const action = "btn btn-secondary flex-1 py-1.5 rounded-lg text-sm";
  return (
    <div className="space-y-3">
      <ul className={`space-y-0.5 rounded-lg font-mono text-center bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary) select-text ${large ? "py-3 text-sm leading-relaxed" : "py-2 text-xs"}`}>
        {lines.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <div className="flex gap-2">
        <button type="button" className={action} onClick={() => copy(text)}>
          {copied ? t("settings.account.twoFactor.copied") : t("settings.account.twoFactor.copy")}
        </button>
        <button type="button" className={action} onClick={() => void saveTextFile(fileName, `${text}\n`)}>
          {t("settings.account.twoFactor.save")}
        </button>
      </div>
      <button type="button" onClick={onDone} className="btn btn-primary w-full py-1.5 rounded-lg text-sm font-medium">{doneLabel}</button>
    </div>
  );
}

export function RecoveryKeyToKeep({ recoveryKey, onDone }: { recoveryKey: string; onDone: () => void }) {
  const { t } = useTranslation();
  // Three groups per line; the copied and saved text stays on one, the only form older apps accept.
  const lines = recoveryKey.match(/.{1,14}(-|$)/g)?.map((line) => line.replace(/-$/, "")) ?? [recoveryKey];
  return (
    <SecretToKeep lines={lines} text={recoveryKey} fileName="voltius-recovery-key.txt" large
      doneLabel={t("layout.recoveryKey.saved")} onDone={onDone} />
  );
}
