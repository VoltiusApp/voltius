import type { HTMLAttributes } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { statusSurface } from "./statusSurface";

interface Props extends HTMLAttributes<HTMLDivElement> {
  error: string;
  onDismiss?: () => void;
}

export function ErrorBanner({ error, onDismiss, className = "mx-(--page-gutter) mt-3", ...rest }: Props) {
  const { t } = useTranslation();
  return (
    <div
      {...rest}
      className={`${className} flex items-center gap-3 px-4 py-2.5 rounded-lg text-xs`}
      style={statusSurface("error")}
    >
      <Icon icon="lucide:circle-alert" width={14} className="shrink-0" />
      <span className="flex-1 min-w-0 wrap-break-word">{error}</span>
      {onDismiss && (
        <button className="underline opacity-70 hover:opacity-100 transition-opacity" onClick={onDismiss}>
          {t("shared.errorBanner.dismiss")}
        </button>
      )}
    </div>
  );
}
