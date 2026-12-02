// Common chrome of a tool tab: a dense toolbar (icon, title, context, actions),
// an optional error line and the scrollable body. Tools pass their keyboard
// shortcuts through `onKeyDown` so they work anywhere inside the tab.
import type { KeyboardEvent, ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ROW_H } from "./controls";

interface Props {
  icon: string;
  title: string;
  /** Context next to the title, e.g. "shop · public". */
  subtitle?: string;
  actions?: ReactNode;
  /** Second toolbar row (filters, pickers). */
  toolbar?: ReactNode;
  error?: string | null;
  onDismissError?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
  /** Body scrolls by default; tools with their own scroll areas pass false. */
  scroll?: boolean;
}

export function ToolFrame({
  icon, title, subtitle, actions, toolbar, error, onDismissError, onKeyDown, children, scroll = true,
}: Props) {
  const { t } = useTranslation();
  return (
    <div className="h-full min-h-0 flex flex-col outline-hidden" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className={`flex items-center gap-2 px-3 ${ROW_H} box-content py-1 shrink-0 border-b border-(--t-border) bg-(--t-bg-toolbar)`}>
        <Icon icon={icon} width={15} className="text-(--t-accent) shrink-0" />
        <h2 className="text-sm font-semibold text-(--t-text-bright) whitespace-nowrap">{title}</h2>
        {subtitle && <span className="text-xs text-(--t-text-dim) truncate min-w-0">{subtitle}</span>}
        <div className="flex-1" />
        <div className="flex items-center gap-1 shrink-0">{actions}</div>
      </div>
      {toolbar && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 shrink-0 border-b border-(--t-border) bg-(--t-bg-base)">
          {toolbar}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 px-3 py-1.5 shrink-0 text-xs border-b"
          style={{
            color: "var(--t-status-error)",
            background: "color-mix(in srgb, var(--t-status-error) 10%, transparent)",
            borderColor: "color-mix(in srgb, var(--t-status-error) 25%, transparent)",
          }}
        >
          <Icon icon="lucide:circle-alert" width={14} className="shrink-0" />
          <span className="flex-1 min-w-0 break-words select-text">{error}</span>
          {onDismissError && (
            <button
              type="button"
              className="underline opacity-80 hover:opacity-100"
              onClick={onDismissError}
            >
              {t("shared.errorBanner.dismiss")}
            </button>
          )}
        </div>
      )}
      <div className={`flex-1 min-h-0 ${scroll ? "overflow-auto" : "flex flex-col"}`}>{children}</div>
    </div>
  );
}
