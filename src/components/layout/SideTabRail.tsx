import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { SIDE_TAB_RAIL_WIDTH, useUIStore } from "@/stores/uiStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import { useWindowView } from "@/stores/workspaceWindowScope";
import { DragHandle } from "@/components/shared/DragHandle";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { NewTabButton, TabStrip } from "@/components/layout/TabStrip";
import { MAX_VIEWPORT_SHARE, maxPanelWidth } from "@/components/layout/SidePanelColumn";

const COLLAPSED_WIDTH = 40;
const KEYBOARD_STEP = 16;

function RailIconButton({ icon, title, onClick }: { icon: string; title: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0 transition-colors"
      style={{ color: "var(--t-text-dim)" }}
      onMouseEnter={(e) => {
        e.currentTarget.style.color = "var(--t-text-primary)";
        e.currentTarget.style.background = "var(--t-bg-toolbar)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.color = "var(--t-text-dim)";
        e.currentTarget.style.background = "transparent";
      }}
    >
      <Icon icon={icon} width={16} />
    </button>
  );
}

/** Desktop side tab rail: the window's tabs shown vertically on the left,
 * always visible across terminal/vault/SFTP views, resizable and collapsible. */
export default function SideTabRail() {
  const { t } = useTranslation();
  const [sideTabs] = useToggle("side-tabs");
  const width = useUIStore((s) => s.sideTabWidth);
  const setWidth = useUIStore((s) => s.setSideTabWidth);
  const collapsed = useUIStore((s) => s.sideTabCollapsed);
  const setCollapsed = useUIStore((s) => s.setSideTabCollapsed);
  const view = useWindowView();
  // Read the limit inside handlers so a window resize is picked up without a
  // re-render. The visible width is the stored width capped at that limit —
  // never measured through the CSS transform that UI scaling applies.
  const maxWidthNow = () => Math.max(1, Math.floor(maxPanelWidth(view.innerWidth)));
  const visibleWidth = () => Math.min(width, maxWidthNow());

  const { dragging, handlers } = usePointerDrag({
    cursor: "col-resize",
    begin: (e) => ({ x: e.clientX, width: visibleWidth() }),
    move: (e, start) => setWidth(Math.min(start.width + (e.clientX - start.x), maxWidthNow())),
  });

  if (!sideTabs) return null;

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const direction = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!direction) return;
    e.preventDefault();
    const maxWidth = maxWidthNow();
    setWidth(Math.min(Math.min(width, maxWidth) + direction * KEYBOARD_STEP, maxWidth));
  };

  return (
    <div
      data-testid="side-tab-rail"
      className="relative flex shrink-0 min-h-0 border-r border-r-(--t-border)"
      style={{ width: collapsed ? COLLAPSED_WIDTH : `min(${width}px, ${MAX_VIEWPORT_SHARE * 100}vw)` }}
    >
      <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden">
        <div className={
          collapsed
            ? "flex flex-col items-center py-1 gap-1 shrink-0"
            : "flex items-center justify-between gap-1 px-2 pt-2 pb-1 shrink-0"
        }>
          <RailIconButton
            icon={collapsed ? "lucide:panel-left-open" : "lucide:panel-left-close"}
            title={t(collapsed ? "layout.sideTabBar.expand" : "layout.sideTabBar.collapse")}
            onClick={() => setCollapsed(!collapsed)}
          />
          <NewTabButton compact />
        </div>
        <TabStrip orientation="vertical" dense={collapsed} />
      </div>
      {!collapsed && (
        <DragHandle
          axis="x"
          dragging={dragging}
          data-testid="side-tab-rail-resize"
          aria-label={t("layout.sideTabBar.resize")}
          title={t("layout.sideTabBar.resize")}
          className="absolute z-10 top-0 bottom-0 right-0 w-2"
          onDoubleClick={() => setWidth(SIDE_TAB_RAIL_WIDTH.default)}
          onKeyDown={onKeyDown}
          {...handlers}
        />
      )}
    </div>
  );
}
