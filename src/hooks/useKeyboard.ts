import { ownerOfSession } from "@/stores/terminalWindowStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useWindowDocument, useWindowView, useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { hasOpenModal } from "@/components/shared/Modal";
import { useEffect } from "react";
import { useUIStore } from "@/stores/uiStore";
import { usePluginStore } from "@/stores/pluginStore";
import { useSessionStore } from "@/stores/sessionStore";
import { closeSessionTabs } from "@/services/closeSession";
import { handleTabHotkey } from "@/services/tabHotkeys";
import { sessionsPinnedFirst } from "@/services/tabLock";
import { matchShortcut, matchTerminalShortcut } from "@/stores/shortcutStore";
import { primaryOnly } from "@/utils/primaryModifier";
import { matchPanelShortcut } from "@/hooks/panelShortcuts";
import { useHistoryStore } from "@/stores/historyStore";
import { openTerminalSearch, isTerminalSearchNavKey, handleTerminalSearchNav, handleAppShortcut } from "@/hooks/useTerminal";
import { pluginSectionIdOf } from "@/components/terminal/terminalPanels";

const CLIPBOARD_TABS = new Set(["hosts", "keychain", "port-forwarding", "snippets"]);

export function useKeyboard() {
  const scope = useWorkspaceWindow();
  const view = useWindowView();
  const doc = useWindowDocument();
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (useAppLockStore.getState().kind) return;

      if (handleTabHotkey(e, scope ?? null)) {
        e.preventDefault();
        return;
      }

      const target = e.target as HTMLElement;
      const tag = target.tagName;
      const isInput = tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;

      // xterm lets some keys bubble (F1 in screen reader mode) after sending them to the shell.
      const matchSearch = target.closest?.(".xterm") ? matchTerminalShortcut : matchShortcut;

      if (matchSearch("omni", e)) {
        e.preventDefault();
        const { omniOpen, setOmniOpen } = useUIStore.getState();
        setOmniOpen(!omniOpen);
        return;
      }

      if (matchShortcut("shortcuts", e)) {
        e.preventDefault();
        const { settingsOpen, settingsSection, setSettingsOpen, openSettings } = useUIStore.getState();
        if (settingsOpen && settingsSection === "shortcuts") {
          setSettingsOpen(false);
        } else {
          openSettings("shortcuts");
        }
        return;
      }

      if (matchShortcut("themes", e)) {
        e.preventDefault();
        const { settingsOpen, setSettingsOpen } = useUIStore.getState();
        setSettingsOpen(!settingsOpen);
        return;
      }

      // Ctrl+F: always prevent the native webview find dialog.
      // If the right panel is open on a section with a search bar, focus that
      // instead. Otherwise open the in-terminal search widget (when the terminal
      // canvas itself has focus, useTerminal's attachCustomKeyEventHandler
      // handles it instead).
      if (matchSearch("terminal-search", e)) {
        e.preventDefault();
        const { rightPanelOpen, rightPanelSection, activeNav } = useUIStore.getState();
        const BUILTIN_SEARCHABLE_SECTIONS = ["snippets", "history"];
        // Not keyed by a literal plugin section id — a plugin opts in via
        // providesPanelSearch so a squatted id can't inherit the Ctrl+F wiring.
        const pluginSectionId = pluginSectionIdOf(rightPanelSection);
        const isPluginSectionSearchable = pluginSectionId !== null &&
          usePluginStore.getState().rightPanelSections.get(pluginSectionId)?.providesPanelSearch === true;
        if (rightPanelOpen && (BUILTIN_SEARCHABLE_SECTIONS.includes(rightPanelSection) || isPluginSectionSearchable)) {
          view.dispatchEvent(new CustomEvent("voltius:focus-panel-search"));
        } else if (activeNav === "terminal") {
          const activeId = useSessionStore.getState().activeSessionId;
          if (activeId) openTerminalSearch(activeId);
        }
        return;
      }

      // Ctrl+G / Shift+Ctrl+G: always prevent the native webview find-next dialog.
      // When the terminal search widget is open, drive it to next/prev result.
      // useTerminal gets first refusal and claims the chord whenever the canvas
      // has focus: xterm cancels the pass-through ^G, and useTerminal stops the
      // event itself when it drives an open widget. What is left for this
      // listener is focus elsewhere — the search input, or outside the canvas.
      if (isTerminalSearchNavKey(e)) {
        e.preventDefault();
        if (useUIStore.getState().activeNav === "terminal") {
          const activeId = useSessionStore.getState().activeSessionId;
          if (activeId) handleTerminalSearchNav(activeId, e);
        }
        return;
      }

      if (isInput) return;

      const activeId = useSessionStore.getState().activeSessionId;
      const terminalId = useUIStore.getState().activeNav === "terminal" ? activeId : null;
      if (handleAppShortcut(e, activeId, terminalId)) {
        e.preventDefault();
        return;
      }

      if (!vaultShortcutsBlocked(doc) && handleVaultShortcut(e, view)) return;

      const panelSection = matchPanelShortcut(e);
      if (panelSection) {
        e.preventDefault();
        useUIStore.getState().toggleRightPanel(panelSection);
        return;
      }

      if (matchShortcut("sidebar", e)) {
        e.preventDefault();
        useUIStore.getState().toggleSidebar();
        return;
      }

      if (matchShortcut("new-tab", e)) {
        e.preventDefault();
        useUIStore.getState().setActiveNav("hosts");
        return;
      }

      if (matchShortcut("close-tab", e)) {
        e.preventDefault();
        const { activeSessionId } = useSessionStore.getState();
        if (activeSessionId) closeSessionTabs([activeSessionId]);
        return;
      }

      if (matchShortcut("next-tab", e)) {
        e.preventDefault();
        const { activeSessionId, setActive } = useSessionStore.getState();
        const sessions = sessionsPinnedFirst(useSessionStore.getState().sessions.filter((s) => ownerOfSession(s.id)?.id === scope?.id));
        if (sessions.length > 1 && activeSessionId) {
          const idx = sessions.findIndex((s) => s.id === activeSessionId);
          const next = sessions[(idx + 1) % sessions.length];
          setActive(next.id);
        }
        return;
      }

      if (matchShortcut("prev-tab", e)) {
        e.preventDefault();
        const { activeSessionId, setActive } = useSessionStore.getState();
        const sessions = sessionsPinnedFirst(useSessionStore.getState().sessions.filter((s) => ownerOfSession(s.id)?.id === scope?.id));
        if (sessions.length > 1 && activeSessionId) {
          const idx = sessions.findIndex((s) => s.id === activeSessionId);
          const prev = sessions[(idx - 1 + sessions.length) % sessions.length];
          setActive(prev.id);
        }
        return;
      }
    };

    view.addEventListener("keydown", handleKeyDown);
    return () => view.removeEventListener("keydown", handleKeyDown);
  }, [view, doc, scope]);
}

// Settings, dialogs and the theme creator cover the vault page and own these keys.
function vaultShortcutsBlocked(doc: Document): boolean {
  return hasOpenModal(doc) || useUIStore.getState().themeCreatorOpen;
}

function handleVaultShortcut(e: KeyboardEvent, view: Window): boolean {
  // Vault tabs only. In the terminal Ctrl+C must stay SIGINT.
  if (CLIPBOARD_TABS.has(useUIStore.getState().activeNav)) {
    // A live text selection owns Ctrl+C: copying a hostname out of a card
    // must reach the OS clipboard, not put the card on the vault clipboard.
    const hasTextSelection = !(view.getSelection()?.isCollapsed ?? true);
    for (const [id, event] of [
      ["copy", "voltius:clipboard-copy"],
      ["cut", "voltius:clipboard-cut"],
      ["paste", "voltius:clipboard-paste"],
    ] as const) {
      if (matchShortcut(id, e)) {
        if (id === "copy" && hasTextSelection) return true;
        e.preventDefault();
        view.dispatchEvent(new CustomEvent(event));
        return true;
      }
    }
  }

  if (primaryOnly(e) && !e.shiftKey && !e.altKey && e.key === "a") {
    e.preventDefault();
    view.dispatchEvent(new CustomEvent("voltius:select-all"));
    return true;
  }

  for (const dir of ["undo", "redo"] as const) {
    if (matchShortcut(dir, e)) {
      e.preventDefault();
      void useHistoryStore.getState()[dir]();
      return true;
    }
  }

  for (const [id, event] of [
    ["delete", "voltius:delete"],
    ["rename", "voltius:rename"],
  ] as const) {
    if (matchShortcut(id, e)) {
      e.preventDefault();
      view.dispatchEvent(new CustomEvent(event));
      return true;
    }
  }
  return false;
}
