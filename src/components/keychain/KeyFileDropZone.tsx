import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useFieldsReadOnly } from "@/components/shared/editAccess";
import { useFileDropZone, type DroppedFileBytes } from "@/hooks/useFileDropZone";
import { pickWithFileInput } from "@/services/systemDialog";

const utf8 = new TextDecoder("utf-8", { fatal: true });

function decodeKeyText(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new Error("binary");
  return utf8.decode(bytes);
}

export function KeyFileDropZone({
  onPrivateKey,
  onPublicKey,
}: {
  onPrivateKey: (v: string) => void;
  onPublicKey: (v: string) => void;
}) {
  const { t } = useTranslation();
  const readOnly = useFieldsReadOnly();
  const [status, setStatus] = useState<"idle" | "ok" | "err">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const flash = (next: "ok" | "err") => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setStatus(next);
    timerRef.current = setTimeout(() => setStatus("idle"), 2000);
  };

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const handleFiles = (files: DroppedFileBytes[]) => {
    try {
      const parsed = files.map(({ name, bytes }) => ({ name, text: decodeKeyText(bytes) }));
      for (const { name, text } of parsed) {
        const isPublic = name.endsWith(".pub") || /^(ssh-|ecdsa-|sk-)/.test(text.trimStart());
        if (isPublic) onPublicKey(text.trim());
        else onPrivateKey(text.trim());
      }
      flash("ok");
    } catch {
      flash("err");
    }
  };

  const { ref, dragging, dropProps, loadWebFiles } = useFileDropZone({
    disabled: readOnly,
    multiple: true,
    onFiles: handleFiles,
    onError: () => flash("err"),
  });

  const toneColor = dragging
    ? "var(--t-accent)"
    : status === "ok"
    ? "var(--t-status-connected)"
    : status === "err"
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
          status === "ok"
            ? "lucide:circle-check-big"
            : status === "err"
            ? "lucide:circle-x"
            : dragging
            ? "lucide:file-down"
            : "lucide:import"
        }
        width={22}
        style={{ color: iconColor, transition: "color 0.15s" }}
      />
      <p className="text-xs text-center" style={{ color: iconColor, transition: "color 0.15s" }}>
        {status === "ok"
          ? t("keychain.dropZone.loaded")
          : status === "err"
          ? t("keychain.dropZone.error")
          : dragging
          ? t("keychain.dropZone.dropToLoad")
          : t("keychain.dropZone.dropHere")}
      </p>
      {status === "idle" && (
        <p className="text-xs text-(--t-text-muted)">
          {t("keychain.dropZone.hint")}
        </p>
      )}
    </div>
  );
}
