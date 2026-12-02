import { useRef } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { FieldBlock, SmallButton } from "./fields";

const MAX_PEM_BYTES = 128 * 1024;

export type PemKind = "certificate" | "privateKey";

/** Checks a PEM file's content; returns the i18n key of the problem or null. */
export function pemProblem(kind: PemKind, pem: string): string | null {
  if (kind === "certificate")
    return pem.includes("-----BEGIN CERTIFICATE-----") && !pem.includes("PRIVATE KEY") ? null : "pemCertificate";
  if (pem.includes("-----BEGIN ENCRYPTED PRIVATE KEY-----")) return "pemEncrypted";
  return pem.includes("-----BEGIN PRIVATE KEY-----") ? null : "pemPkcs8";
}

/**
 * Picks a PEM file. `saved` marks a secret stored in the vault that is never
 * read back: the field then offers to replace or forget it.
 */
export function PemField({
  label,
  kind,
  loaded,
  saved,
  disabled,
  hint,
  onLoad,
  onRemove,
  onError,
}: {
  label: string;
  kind: PemKind;
  loaded: boolean;
  saved?: boolean;
  disabled?: boolean;
  hint?: string;
  onLoad: (pem: string) => void;
  onRemove: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);

  async function read(file: File) {
    if (file.size > MAX_PEM_BYTES) return onError(t("database.connections.validation.pemTooLarge"));
    const pem = await file.text();
    const problem = pemProblem(kind, pem);
    if (problem) return onError(t("database.connections.validation." + problem));
    onLoad(pem);
  }

  const state = loaded ? "loaded" : saved ? "saved" : "none";
  return (
    <FieldBlock label={label} hint={hint}>
      <div className="flex items-center gap-1.5 min-h-8">
        <Icon
          icon={state === "none" ? "lucide:file-question" : kind === "certificate" ? "lucide:file-badge" : "lucide:key-round"}
          width={14}
          className={state === "none" ? "text-(--t-text-dim)" : "text-(--t-status-connected)"}
        />
        <span className="flex-1 truncate text-xs text-(--t-text-secondary)">
          {t("database.connections.pem." + state)}
        </span>
        <SmallButton
          icon="lucide:folder-open"
          label={state === "none" ? t("database.connections.pem.choose") : t("database.connections.pem.replace")}
          disabled={disabled}
          onClick={() => input.current?.click()}
        />
        {state !== "none" && (
          <SmallButton icon="lucide:x" label={t("database.connections.pem.remove")} disabled={disabled} onClick={onRemove} />
        )}
      </div>
      <input
        ref={input}
        type="file"
        hidden
        aria-label={label}
        accept={kind === "certificate" ? ".pem,.crt,.cer" : ".pem,.key"}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void read(file).catch((err: unknown) => onError(String(err)));
        }}
      />
    </FieldBlock>
  );
}
