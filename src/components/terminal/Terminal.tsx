import { useEffect } from "react";
import type React from "react";
import { useTerminal } from "@/hooks/useTerminal";
import { TerminalMinimap } from "@/components/terminal/TerminalMinimap";
import { useToggle } from "@/stores/toggleSettingsStore";
import { terminalViewportClass } from "@/components/terminal/terminalLayout";
import "@xterm/xterm/css/xterm.css";
import type { TerminalTransport } from "@/types";

interface Props {
  sessionId: string;
  sessionType: TerminalTransport;
  onClosed?: (remoteExit: boolean) => void;
  active?: boolean;
  /** False while the view is mounted but off screen (a background tab). */
  visible?: boolean;
  inputGate?: React.RefObject<() => boolean>;
  encoding?: string;
  onResize?: (cols: number, rows: number) => void;
  /** Mobile: never render the minimap (sized for desktop widths → causes overflow). */
  compact?: boolean;
}

export default function TerminalView({ sessionId, sessionType, onClosed, active, visible = true, inputGate, encoding, onResize, compact }: Props) {
  const { attach, activate, fit, setVisible } = useTerminal({ sessionId, sessionType, onClosed, inputGate, encoding, onResize });
  const [scrollMinimapEnabled] = useToggle("scroll-minimap");
  const showMinimap = scrollMinimapEnabled && !compact;

  useEffect(() => setVisible(visible), [visible, setVisible]);

  useEffect(() => {
    if (active) {
      activate();
      fit();
    }
  }, [active, activate, fit]);

  return (
    <div className={`relative h-full w-full pl-3.5 pr-2.5${compact ? " terminal-compact" : ""}`}>
      <div className={terminalViewportClass(showMinimap)}>
        <div ref={attach} className="h-full w-full" />
      </div>
      {showMinimap && (
        <div className="absolute right-1 top-1 bottom-1 w-24 rounded-xs overflow-hidden opacity-80 hover:opacity-100 transition-opacity">
          <TerminalMinimap sessionId={sessionId} visible={visible} />
        </div>
      )}
    </div>
  );
}
