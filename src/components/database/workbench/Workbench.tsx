// Workbench of one session: production stripe, resizable/collapsible explorer,
// tab strip with the kept-alive tab views, status bar, command palette and the
// shortcut overview.
import { memo, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { DragHandle } from "@/components/shared/DragHandle";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import {
  EXPLORER_DEFAULT_WIDTH,
  useDatabaseWorkbench,
  type WorkbenchSession,
} from "@/stores/databaseWorkbenchStore";
import { environmentColor } from "../connections/openConnection";
import { CommandPalette } from "./CommandPalette";
import { Explorer } from "./explorer/Explorer";
import { ShortcutsPopover } from "./ShortcutsPopover";
import { StatusBar } from "./StatusBar";
import { TabContent } from "./TabContent";
import { TabStrip } from "./TabStrip";
import { setExplorer } from "./tabActions";
import { useWorkbenchShortcuts } from "./useWorkbenchShortcuts";

export const EXPLORER_MIN_WIDTH = 180;
export const EXPLORER_MAX_WIDTH = 640;

export function clampExplorerWidth(width: number): number {
  return Math.round(Math.max(EXPLORER_MIN_WIDTH, Math.min(EXPLORER_MAX_WIDTH, width)));
}

function ProductionStripe({ session }: { session: WorkbenchSession }) {
  const { t } = useTranslation();
  // Always the production red, even when the profile has its own accent color.
  const color = environmentColor("production") ?? "var(--t-status-error)";
  return (
    <div
      role="note"
      className="flex items-center justify-center gap-2 h-6 shrink-0 text-[11px] font-semibold uppercase tracking-wider"
      style={{
        color,
        borderBottom: `1px solid color-mix(in srgb, ${color} 55%, transparent)`,
        background: `repeating-linear-gradient(135deg, color-mix(in srgb, ${color} 16%, transparent) 0 10px, color-mix(in srgb, ${color} 7%, transparent) 10px 20px)`,
      }}
    >
      <Icon icon="lucide:shield-alert" width={13} />
      {t("database.workbench.production.title")}
      <span className="font-normal normal-case tracking-normal text-(--t-text-secondary)">
        {session.writable
          ? t("database.workbench.production.writable")
          : t("database.workbench.production.readOnly")}
      </span>
    </div>
  );
}

function ExplorerPane({ session }: { session: WorkbenchSession }) {
  const { t } = useTranslation();
  const paneRef = useRef<HTMLDivElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = dragWidth ?? session.explorer.width;
  const { dragging, handlers } = usePointerDrag({
    cursor: "col-resize",
    begin: () => paneRef.current?.getBoundingClientRect().left ?? 0,
    move: (e, left) => setDragWidth(clampExplorerWidth(e.clientX - left)),
  });
  const commit = (e: React.PointerEvent<HTMLElement>) => {
    handlers.onPointerUp(e);
    if (dragWidth !== null) setExplorer(session.id, { width: dragWidth });
    setDragWidth(null);
  };
  const nudge = (delta: number) => setExplorer(session.id, { width: clampExplorerWidth(width + delta) });
  return (
    <>
      <div
        ref={paneRef}
        style={{ width }}
        className="flex flex-col shrink-0 min-h-0 border-r border-(--t-border) bg-(--t-bg-toolbar)"
      >
        <Explorer session={session} />
      </div>
      <DragHandle
        axis="x"
        dragging={dragging}
        aria-label={t("database.workbench.explorer.resize")}
        aria-valuenow={width}
        aria-valuemin={EXPLORER_MIN_WIDTH}
        aria-valuemax={EXPLORER_MAX_WIDTH}
        title={t("database.workbench.explorer.resizeHint")}
        className="w-1.5 -mx-[3px] z-10 shrink-0"
        {...handlers}
        onPointerUp={commit}
        onPointerCancel={commit}
        onDoubleClick={() => setExplorer(session.id, { width: EXPLORER_DEFAULT_WIDTH })}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            nudge(e.key === "ArrowLeft" ? -16 : 16);
          }
        }}
      />
    </>
  );
}

export const Workbench = memo(function Workbench({
  session,
  active,
}: {
  session: WorkbenchSession;
  /** The page is visible and this is the selected session (shortcuts, palette). */
  active: boolean;
}) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const paletteOpen = useDatabaseWorkbench((s) => s.paletteOpen);
  const setPaletteOpen = useDatabaseWorkbench((s) => s.setPaletteOpen);
  const toggleShortcuts = useCallback(() => setShortcutsOpen((open) => !open), []);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);
  useWorkbenchShortcuts(session.id, active, toggleShortcuts);
  return (
    <div className="relative flex flex-col flex-1 min-h-0 min-w-0">
      {session.environment === "production" && <ProductionStripe session={session} />}
      <div className="flex flex-1 min-h-0">
        {!session.explorer.collapsed && <ExplorerPane session={session} />}
        <main className="flex flex-col flex-1 min-w-0 min-h-0">
          <TabStrip session={session} />
          <TabContent session={session} />
        </main>
      </div>
      <StatusBar session={session} shortcutsOpen={shortcutsOpen} onToggleShortcuts={toggleShortcuts} />
      {active && paletteOpen && (
        <CommandPalette
          session={session}
          onClose={() => setPaletteOpen(false)}
          onShowShortcuts={() => setShortcutsOpen(true)}
        />
      )}
      {shortcutsOpen && <ShortcutsPopover onClose={closeShortcuts} />}
    </div>
  );
});
