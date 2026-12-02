// Vertical editor/result split with a draggable, keyboard-operable handle.
// Double-click resets; the last ratio is reused by new query tabs.
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DragHandle } from "@/components/shared/DragHandle";
import { usePointerDrag } from "@/hooks/usePointerDrag";

const DEFAULT_RATIO = 0.45;
const MIN_RATIO = 0.12;
const MAX_RATIO = 0.88;
const KEY_STEP = 0.05;
let lastRatio = DEFAULT_RATIO;

const clamp = (ratio: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));

export function EditorResultSplit({ editor, results }: { editor: ReactNode; results: ReactNode }) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const [ratio, setRatioState] = useState(lastRatio);
  const setRatio = (next: number) => {
    lastRatio = clamp(next);
    setRatioState(lastRatio);
  };
  const { dragging, handlers } = usePointerDrag({
    cursor: "row-resize",
    begin: () => null,
    move: (e) => {
      const rect = container.current?.getBoundingClientRect();
      if (rect && rect.height > 0) setRatio((e.clientY - rect.top) / rect.height);
    },
  });

  return (
    <div ref={container} className="flex flex-col flex-1 min-h-0 min-w-0">
      <div className="min-h-0 overflow-hidden" style={{ flexBasis: ratio * 100 + "%", flexGrow: 0, flexShrink: 0 }}>
        {editor}
      </div>
      <DragHandle
        axis="y"
        dragging={dragging}
        className="h-1.5 -my-0.5 z-10 shrink-0 bg-(--t-border) bg-clip-content py-[2px]"
        aria-label={t("database.query.split.resize")}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={Math.round(MIN_RATIO * 100)}
        aria-valuemax={Math.round(MAX_RATIO * 100)}
        onDoubleClick={() => setRatio(DEFAULT_RATIO)}
        onKeyDown={(e) => {
          const step = e.key === "ArrowUp" ? -KEY_STEP : e.key === "ArrowDown" ? KEY_STEP : 0;
          if (!step) return;
          e.preventDefault();
          setRatio(ratio + step);
        }}
        {...handlers}
      />
      <div className="flex-1 min-h-0">{results}</div>
    </div>
  );
}
