import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { GREYED_CLASS } from "@/components/shared/greyed";
import { useStatusBarMounted } from "@/stores/statusBarStore";
import { windowOf } from "@/stores/workspaceWindowScope";
import { panelTransition } from "@/components/shared/panelMotion";
import { DragHandle } from "@/components/shared/DragHandle";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { toLayoutPx } from "@/utils/layoutPx";

const KEYBOARD_STEP = 16;
export const MAX_VIEWPORT_SHARE = 0.5;

/** Largest width a docked panel may take in a viewport, after `gutter` px. */
export function maxPanelWidth(viewportWidth: number, gutter = 0): number {
  return viewportWidth * MAX_VIEWPORT_SHARE - gutter;
}

export interface SidePanelResize {
  min: number;
  max: number;
  defaultWidth: number;
  onChange: (cardWidth: number) => void;
  label: string;
}

interface SidePanelColumnProps {
  open: boolean;
  side: "left" | "right";
  columnWidth: number | string;
  cardWidth: string;
  resize?: SidePanelResize;
  testId?: string;
  children: ReactNode;
}

export function sidePanelWidthStyles(cardWidth: number, gutter: number) {
  const column = `min(${cardWidth + gutter}px, ${MAX_VIEWPORT_SHARE * 100}vw)`;
  return { columnWidth: column, cardWidth: `calc(${column} - ${gutter}px)` };
}

export function SidePanelColumn({ open, side, columnWidth, cardWidth, resize, testId, children }: SidePanelColumnProps) {
  const statusBarMounted = useStatusBarMounted();
  const columnRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const bottomInset = statusBarMounted ? "calc(24px + 0.5rem)" : "0.5rem";
  const width = typeof columnWidth === "number" ? `${columnWidth}px` : columnWidth;
  // Shifting by the full column width keeps the card riding the column's inner edge as it resizes.
  const closedShift = side === "right" ? width : `-${width}`;
  const { dragging, handlers } = useSidePanelDrag(side, resize, columnRef, cardRef);
  const cardStyle: CSSProperties = {
    width: cardWidth,
    bottom: bottomInset,
    transform: open ? undefined : `translateX(${closedShift})`,
    transition: panelTransition(open, "transform"),
  };

  return (
    <div
      ref={columnRef}
      data-testid={testId}
      className="relative shrink-0 overflow-hidden bg-(--t-bg-terminal)"
      style={{ width: open ? width : 0, transition: dragging ? "none" : panelTransition(open, "width") }}
    >
      <aside
        ref={cardRef}
        data-testid={testId ? `${testId}-card` : undefined}
        className={`flex flex-col absolute inset-y-2 ${side === "right" ? "right-2" : "left-2"} bg-(--t-bg-modal) border border-(--t-border) overflow-hidden rounded-[0.8rem]`}
        style={cardStyle}
        inert={!open}
        aria-hidden={!open}
      >
        {children}
      </aside>
      {resize && open && (
        <DragHandle
          axis="x"
          dragging={dragging}
          data-testid={testId ? `${testId}-resize` : undefined}
          aria-label={resize.label}
          title={resize.label}
          className={`absolute z-10 w-2.5 ${side === "right" ? "left-0" : "right-0"}`}
          style={{ top: "0.5rem", bottom: bottomInset }}
          onDoubleClick={() => resize.onChange(resize.defaultWidth)}
          {...handlers}
        />
      )}
      {statusBarMounted && (
        <div
          data-testid={testId ? `${testId}-status-filler` : undefined}
          className="absolute inset-x-0 bottom-0 border-t border-t-(--t-border)"
          style={{ height: 24, background: "var(--t-bg-status-bar)" }}
        />
      )}
    </div>
  );
}

export function PanelIconButton({ title, icon, iconWidth, disabled, onClick }: { title: string; icon: string; iconWidth: number; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" title={title} disabled={disabled} onClick={onClick}
      className={`size-8 flex items-center justify-center rounded-lg text-(--t-text-muted) enabled:hover:bg-(--t-bg-elevated) enabled:hover:text-(--t-text-primary) ${GREYED_CLASS}`}>
      <Icon icon={icon} width={iconWidth} />
    </button>
  );
}

/** The expand-all and collapse-all pair of a panel that lists folders. */
export function FoldAllButtons({ disabled, onChange }: { disabled: boolean; onChange: (collapsed: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <PanelIconButton title={t("layout.hostTree.expandAll")} icon="lucide:unfold-vertical" iconWidth={14} disabled={disabled} onClick={() => onChange(false)} />
      <PanelIconButton title={t("layout.hostTree.collapseAll")} icon="lucide:fold-vertical" iconWidth={14} disabled={disabled} onClick={() => onChange(true)} />
    </>
  );
}

function useSidePanelDrag(
  side: "left" | "right",
  resize: SidePanelResize | undefined,
  columnRef: RefObject<HTMLDivElement | null>,
  cardRef: RefObject<HTMLElement | null>,
) {
  const grow = side === "right" ? -1 : 1;

  const measure = () => {
    const column = toLayoutPx(columnRef.current?.getBoundingClientRect().width ?? 0);
    const card = toLayoutPx(cardRef.current?.getBoundingClientRect().width ?? 0);
    return { card, maxCard: maxPanelWidth(windowOf(columnRef.current).innerWidth, column - card) };
  };

  const apply = (next: number, maxCard: number) => {
    if (!resize) return;
    resize.onChange(Math.round(Math.max(resize.min, Math.min(resize.max, maxCard, next))));
  };

  const { dragging, handlers } = usePointerDrag({
    cursor: "col-resize",
    begin: measure,
    move: (_e, start, dx) => apply(start.card + grow * dx, start.maxCard),
  });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const direction = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!direction) return;
    e.preventDefault();
    const { card, maxCard } = measure();
    apply(card + grow * direction * KEYBOARD_STEP, maxCard);
  };

  return { dragging, handlers: { ...handlers, onKeyDown } };
}
