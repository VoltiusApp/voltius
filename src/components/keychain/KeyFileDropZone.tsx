import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useFieldsReadOnly } from "@/components/shared/editAccess";
import { formatFileDropError, useFileDropZone, type DroppedFileBytes } from "@/hooks/useFileDropZone";
import { isCertificateText } from "@/services/credentialLogic";
import { pickWithFileInput } from "@/services/systemDialog";
import { decodeLegacyText } from "@/utils/decodeLegacyText";

type FlashState = { kind: "idle" } | { kind: "ok" } | { kind: "err"; message: string };

function decodeKeyText(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new Error("binary");
  return decodeLegacyText(bytes);
}

export function KeyFileDropZone({
  onPrivateKey,
  onPublicKey,
  onCertificate,
}: {
  onPrivateKey: (v: string) => void;
  onPublicKey: (v: string) => void;
  onCertificate?: (v: string) => void;
}) {
  const { t } = useTranslation();
  const readOnly = useFieldsReadOnly();
  const [flashState, setFlashState] = useState<FlashState>({ kind: "idle" });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const flash = (next: Exclude<FlashState, { kind: "idle" }>) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setFlashState(next);
    timerRef.current = setTimeout(() => setFlashState({ kind: "idle" }), 2000);
  };

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const handleFiles = (files: DroppedFileBytes[]) => {
    if (!files.length) return;
    const slots: { private?: string; public?: string; certificate?: string } = {};
    for (const { name, bytes } of files) {
      let text: string;
      try {
        text = decodeKeyText(bytes).trim();
      } catch {
        flash({ kind: "err", message: t("keychain.dropZone.errorNamed", { name }) });
        return;
      }
      const slot = isCertificateText(text) || /-cert\.pub$/i.test(name)
        ? "certificate"
        : name.endsWith(".pub") || /^(ssh-|ecdsa-|sk-)/.test(text)
        ? "public"
        : "private";
      if (slots[slot] !== undefined) {
        flash({ kind: "err", message: t("keychain.dropZone.multiplePerField") });
        return;
      }
      slots[slot] = text;
    }
    if (slots.certificate !== undefined && !onCertificate && slots.private === undefined && slots.public === undefined) {
      flash({ kind: "err", message: t("keychain.dropZone.errorNamed", { name: files[0].name }) });
      return;
    }
    if (slots.private !== undefined) onPrivateKey(slots.private);
    if (slots.public !== undefined) onPublicKey(slots.public);
    if (slots.certificate !== undefined) onCertificate?.(slots.certificate);
    flash({ kind: "ok" });
  };

  const { ref, dragging, dropProps, loadWebFiles } = useFileDropZone({
    disabled: readOnly,
    multiple: true,
    onFiles: handleFiles,
    onError: (err) => flash({ kind: "err", message: formatFileDropError(err, t) }),
  });

  const toneColor = dragging
    ? "var(--t-accent)"
    : flashState.kind === "ok"
    ? "var(--t-status-connected)"
    : flashState.kind === "err"
    ? "var(--t-status-error)"
    : null;
  const borderColor = toneColor ?? "var(--t-border)";
  const iconColor = toneColor ?? "var(--t-text-dim)";
  const bgColor = dragging
    ? "color-mix(in srgb, var(--t-accent) 8%, transparent)"
    : "transparent";

  return (
    <div
      ref={ref}
      className="m-3 flex flex-col items-center justify-center gap-2 rounded-lg py-5 transition-all duration-150"
      style={{
        border: `1.5px dashed ${borderColor}`,
        background: bgColor,
        cursor: readOnly ? "default" : "pointer",
      }}
      onClick={() => { if (!readOnly && inputRef.current) pickWithFileInput(inputRef.current); }}
      {...dropProps}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        accept=".pem,.key,.pub,.ppk,*"
        onChange={(e) => { loadWebFiles(e.target.files); e.target.value = ""; }}
      />
      <Icon
        icon={
          flashState.kind === "ok"
            ? "lucide:circle-check-big"
            : flashState.kind === "err"
            ? "lucide:circle-x"
            : dragging
            ? "lucide:file-down"
            : "lucide:import"
        }
        width={22}
        style={{ color: iconColor, transition: "color 0.15s" }}
      />
      <p className="text-xs text-center" style={{ color: iconColor, transition: "color 0.15s" }}>
        {flashState.kind === "ok"
          ? t("keychain.dropZone.loaded")
          : flashState.kind === "err"
          ? flashState.message
          : dragging
          ? t("keychain.dropZone.dropToLoad")
          : t("keychain.dropZone.dropHere")}
      </p>
      {flashState.kind === "idle" && (
        <p className="text-xs text-(--t-text-muted)">
          {t("keychain.dropZone.hint")}
        </p>
      )}
    </div>
  );
}
