import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { certificateStatus, isCertificateText, type CertificateStatus } from "@/services/credentialLogic";
import { certificateInfo } from "@/services/keyCertificate";
import { formatDateTime, formatList } from "@/utils/localeFormat";

export function isCertificateInvalid(value: string): boolean {
  return value.trim() !== "" && !isCertificateText(value);
}

function useCertificateStatus(certificate: string, publicKey: string): CertificateStatus | null {
  const [result, setResult] = useState<{ input: string; status: CertificateStatus } | null>(null);
  const text = certificate.trim();
  const key = publicKey.trim();
  const input = `${text}\n${key}`;
  useEffect(() => {
    if (!isCertificateText(text)) return;
    let live = true;
    void certificateInfo(text, key || undefined).then((info) => {
      if (live) setResult({ input, status: certificateStatus(info, Date.now() / 1000) });
    });
    return () => { live = false; };
  }, [input, key, text]);
  return result?.input === input ? result.status : null;
}

export function CertificateField({
  value,
  onChange,
  publicKey,
}: {
  value: string;
  onChange: (value: string) => void;
  publicKey: string;
}) {
  const { t } = useTranslation();
  const invalid = isCertificateInvalid(value);
  const status = useCertificateStatus(value, publicKey);

  let tone: "error" | "dim" = "dim";
  let message = t("keychain.keyForm.certificateHint");
  if (invalid) {
    tone = "error";
    message = t("keychain.keyForm.certificateInvalid");
  } else if (value.trim() && status) {
    tone = status.tone;
    if (status.key === "otherKey" || status.key === "unreadable") {
      message = t(`keychain.keyForm.certificateStatus.${status.key}`);
    } else {
      const validity = status.key === "validForever"
        ? t("keychain.keyForm.certificateStatus.validForever")
        : t(`keychain.keyForm.certificateStatus.${status.key}`, { date: formatDateTime(new Date(status.at * 1000)) });
      const principals = status.principals.length
        ? t("keychain.keyForm.certificateStatus.principals", { principals: formatList(status.principals) })
        : t("keychain.keyForm.certificateStatus.anyPrincipal");
      message = `${validity} · ${principals}`;
    }
  }

  return (
    <div>
      <label className={formLabelClass} style={formLabelStyle}>
        {t("keychain.keyForm.certificate")} <span className="text-(--t-text-dim) font-normal">{t("keychain.common.optional")}</span>
      </label>
      <textarea
        className={`${formInputClass} h-20 font-mono text-[11px] resize-none`}
        style={formInputStyle}
        value={value}
        placeholder="ssh-ed25519-cert-v01@openssh.com AAAA…"
        spellCheck={false}
        aria-invalid={invalid}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className={`mt-1 text-[10px] leading-relaxed ${tone === "error" ? "text-(--t-status-error)" : "text-(--t-text-dim)"}`}>
        {message}
      </p>
    </div>
  );
}
