import { useEffect } from "react";
import { launchLocal } from "@/services/launch";
import { matchShortcut } from "@/stores/shortcutStore";

export function useLocalTerminalShortcut(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.getModifierState("AltGraph")) return;
      if (!matchShortcut("open-local-terminal", event)) return;

      const target = event.target;
      if (target instanceof HTMLElement) {
        const editing = target.isContentEditable || target.matches("input, select, textarea:not(.xterm-helper-textarea)");
        if (editing || target.closest('[role="dialog"], [aria-modal="true"]')) return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) launchLocal();
    };

    // Claim the chord before xterm can forward it to a local, SSH or shared session.
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);
}
