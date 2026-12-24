import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useRipple } from "@/hooks/useRipple";
import { nativeWindowOf } from "@/services/focusWorkspaceWindow";
import type { WindowScope } from "@/stores/workspaceWindowScope";

export const TITLE_BAR_HEIGHT = "h-[4.133rem]";

export function WindowControls({ scope }: { scope?: WindowScope | null }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-0.5 px-2 shrink-0">
      <WindowButton onClick={() => void nativeWindowOf(scope).then((w) => w?.minimize())} title={t("layout.titleBar.minimize")}>
        <Icon icon="lucide:minus" width={20} />
      </WindowButton>
      <WindowButton onClick={() => void nativeWindowOf(scope).then((w) => w?.toggleMaximize())} title={t("layout.titleBar.maximize")}>
        <Icon icon="lucide:square" width={15} />
      </WindowButton>
      <WindowButton onClick={() => void nativeWindowOf(scope).then((w) => w?.close())} title={t("layout.titleBar.close")}>
        <Icon icon="lucide:x" width={20} />
      </WindowButton>
    </div>
  );
}

function WindowButton({ onClick, title, children }: {
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  const { createRipple, rippleEls } = useRipple();
  return (
    <button
      onClick={onClick}
      onPointerDown={createRipple}
      title={title}
      className="flex items-center justify-center size-8 rounded-md transition-colors text-(--t-text-dim) bg-transparent relative overflow-hidden"
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-elevated)";
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = "transparent";
      }}
    >
      {rippleEls}
      {children}
    </button>
  );
}
