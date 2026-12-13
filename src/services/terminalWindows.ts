import { listen } from "@tauri-apps/api/event";
import i18n from "@/i18n";
import { invoke, isTauri } from "@/lib/invoke";
import { mainLayoutStore, findLeaf, findSessionPane, getPaneSessionIds } from "@/stores/layoutStore";
import { mainSessionStore } from "@/stores/sessionStore";
import { createWindowScope, disposeWindowScope, focusedWorkspaceWindow, windowScope } from "@/stores/workspaceWindowScope";
import { applyWindowView, currentWindowView } from "@/stores/workspaceWindowView";
import { useVaultStore } from "@/stores/vaultStore";
import { mainUIStore, useUIStore } from "@/stores/uiStore";
import { useTerminalWindows, ownerOfSession, type TerminalWindow } from "@/stores/terminalWindowStore";
import type { SavedTerminalWindow, WindowPlacement } from "@/stores/terminalWindowState";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { sessionLabel } from "@/utils/sessionLabel";
import { appToast } from "./appToast";
import { revealSession, selectSessionLayout } from "./tabActivation";
import { isMobileShell } from "@/utils/platform";
import { runDesktopShortcut } from "@/stores/shortcutStore";

export function terminalTabSessions(key: string) {
  const { sessions } = mainSessionStore.getState();
  const { splitTabs } = mainLayoutStore.getState();
  const id = key.slice(key.indexOf(":") + 1);
  const tabId = key.startsWith("split:") ? id : findSessionPane(splitTabs, id)?.tabId;
  const tab = splitTabs.find((t) => t.id === tabId);
  const ids = tab ? getPaneSessionIds(tab.root) : [id];
  const active = (tab && findLeaf(tab.root, tab.activePaneId)?.sessionId) || ids[0];
  const supported = ids.every((sid) => sessions.some((s) => s.id === sid && s.type !== "web" && s.type !== "editor"));
  return { ids, active, supported };
}

export function terminalWindowMenu(key: string, ownerId?: string): ContextMenuItem[] {
  if (!terminalTabSessions(key).supported) return [];
  const { windows } = useTerminalWindows.getState();
  const { sessions } = mainSessionStore.getState();
  const target = (label: string, id: string) => ({ label, onClick: () => { void moveTerminalTab(key, id); } });
  return [{
    label: i18n.t("layout.terminalWindows.move"),
    icon: "lucide:app-window",
    children: [
      target(i18n.t("layout.terminalWindows.newWindow"), "new"),
      ...(ownerId ? [target(i18n.t("layout.terminalWindows.mainWindow"), "main")] : []),
      ...windows.filter((w) => w.id !== ownerId).map((w) => {
        const active = sessions.find((s) => s.id === w.activeSessionId);
        return target(i18n.t("layout.terminalWindows.windowName", {
          number: windows.indexOf(w) + 1, title: active ? sessionLabel(active) : "Voltius",
        }), w.id);
      }),
    ],
  }];
}

function selectMainTab() {
  const { sessions, activeSessionId } = mainSessionStore.getState();
  if (activeSessionId && sessions.some((s) => s.id === activeSessionId) && !ownerOfSession(activeSessionId)) return;
  const fallback = sessions.find((s) => !ownerOfSession(s.id));
  if (fallback) revealSession(fallback.id);
  else {
    mainLayoutStore.getState().setSplitTabActive(false);
    mainSessionStore.setState({ activeSessionId: null });
    mainUIStore.getState().leaveTerminal();
  }
}

function copyAppearance(doc: Document, root: HTMLElement) {
  const original = document.documentElement;
  const originalRoot = document.getElementById("root");
  const apply = () => {
    for (const attr of Array.from(doc.documentElement.attributes)) {
      if (!original.hasAttribute(attr.name)) doc.documentElement.removeAttribute(attr.name);
    }
    for (const attr of Array.from(original.attributes)) doc.documentElement.setAttribute(attr.name, attr.value);
    root.style.cssText = originalRoot?.style.cssText ?? "";
    doc.body.className = document.body.className;
    doc.body.style.cssText = document.body.style.cssText;
  };
  const copies = new Map<Element, Element>();
  const styles = () => {
    const sources = Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]'));
    let next: Element | null = null;
    // Keep loaded links in place when an editor inserts or updates its own stylesheet.
    for (const source of sources.reverse()) {
      let copy = copies.get(source);
      if (!copy || !copy.isEqualNode(source)) {
        const updated = doc.importNode(source, true);
        if (copy) copy.replaceWith(updated);
        copy = updated;
        copies.set(source, copy);
      }
      if (!copy.parentNode || (next && !(copy.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING))) {
        doc.head.insertBefore(copy, next);
      }
      next = copy;
    }
    for (const [source, copy] of copies) {
      if (source.matches('style, link[rel="stylesheet"]') && document.head.contains(source)) continue;
      copy.remove();
      copies.delete(source);
    }
  };
  apply();
  styles();
  const appearance = new MutationObserver(apply);
  for (const node of [original, originalRoot, document.body]) if (node) appearance.observe(node, { attributes: true });
  const sheets = new MutationObserver(styles);
  sheets.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true });
  return () => { appearance.disconnect(); sheets.disconnect(); };
}

// window.open is synchronous, but WebView2 creates the native window and navigates its
// initially blank document asynchronously. Commit the transfer only once its real root exists.
async function openSurface(id: string, saved?: WindowPlacement) {
  const url = new URL("/terminal-window.html", window.location.href);
  url.searchParams.set("id", id);
  const popup = window.open(url.href, `terminal-${id}`, "popup,width=900,height=610");
  if (!popup) throw new Error("popup blocked");
  let cleanup: (() => void) | undefined;
  try {
    const deadline = Date.now() + 10000;
    let root: HTMLElement | null = null;
    while (!popup.closed && Date.now() < deadline) {
      try { root = popup.document.getElementById("root"); } catch {
        // The intermediate about:blank can be opaque while the webview navigates.
      }
      if (root) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!root || popup.closed) throw new Error("terminal window did not open");
    cleanup = copyAppearance(root.ownerDocument, root);
    const placement = isTauri()
      ? (await invoke<WindowPlacement | null>("terminal_window_ready", { id, placement: saved ?? null })) ?? saved
      : saved;
    const unbind = cleanup;
    return { root, placement, dispose: () => { unbind(); if (!popup.closed) popup.close(); } };
  } catch (e) {
    cleanup?.();
    popup.close();
    throw e;
  }
}

const surfaces = new Map<string, () => void>();
const transfers = new Map<string, symbol>();

async function moveSessions(ids: string[], active: string | null, target: string, saved?: SavedTerminalWindow) {
  const origin = focusedWorkspaceWindow()?.id ?? null;
  const token = Symbol();
  for (const id of ids) transfers.set(id, token);
  let created: Awaited<ReturnType<typeof openSurface>> | undefined;
  try {
    const store = useTerminalWindows.getState();
    let dest: TerminalWindow | null = null;
    if (target === "new") {
      const id = saved?.id ?? crypto.randomUUID();
      created = await openSurface(id, saved?.placement);
      dest = { id, root: created.root, placement: created.placement, sessionIds: ids, activeSessionId: active };
    } else if (target !== "main") {
      dest = store.windows.find((w) => w.id === target) ?? null;
      if (!dest || dest.root.ownerDocument.defaultView?.closed) return;
    }
    if (ids.some((id) => transfers.get(id) !== token || !mainSessionStore.getState().sessions.some((s) => s.id === id))) return;
    if (created && dest) {
      const scope = createWindowScope(dest.id, dest.root.ownerDocument);
      if (saved?.view) applyWindowView(saved.view, scope);
      else if (active) useUIStore.forWindow(scope).getState().setActiveNav("terminal");
      dest.view = currentWindowView(scope);
      const syncView = () => {
        const view = currentWindowView(scope);
        if (JSON.stringify(view) !== JSON.stringify(useTerminalWindows.getState().windows.find((w) => w.id === scope.id)?.view))
          useTerminalWindows.getState().setView(scope.id, view);
      };
      scope.cleanup.add(useUIStore.forWindow(scope).subscribe(syncView));
      scope.cleanup.add(useVaultStore.forWindow(scope).subscribe(syncView));
      const dispose = created.dispose;
      surfaces.set(dest.id, () => { disposeWindowScope(scope.id); dispose(); });
      created = undefined;
    }
    store.move(ids, active, dest);
    if (dest) {
      if (!saved && active) {
        const ui = useUIStore.forWindow(windowScope(dest.id)).getState();
        ui.setSftpPanelOpen(false);
        ui.setActiveNav("terminal");
      }
      if (active) selectMainTab();
    } else if (active) revealSession(active);
  } catch {
    appToast("error", i18n.t("layout.terminalWindows.openFailed"), { windowId: origin });
  } finally {
    created?.dispose();
    for (const id of ids) if (transfers.get(id) === token) transfers.delete(id);
  }
}

export function openWorkspaceWindow() {
  return moveSessions([], null, "new");
}

export function handleNewWindowShortcut(e: KeyboardEvent): boolean {
  return runDesktopShortcut("new-window", e, () => { void openWorkspaceWindow(); });
}

export function moveTerminalTab(key: string, target: string, groupSessionIds?: string[]) {
  if (groupSessionIds) {
    const active = key.slice("session:".length);
    const owner = ownerOfSession(active)?.id;
    const valid = groupSessionIds.every((id) => {
      const tab = terminalTabSessions(`session:${id}`);
      return tab.supported && tab.ids.length === 1 && ownerOfSession(id)?.id === owner;
    });
    if (valid && groupSessionIds.includes(active)) return moveSessions(groupSessionIds, active, target);
    return;
  }
  const { ids, active, supported } = terminalTabSessions(key);
  if (supported) return moveSessions(ids, active, target);
}

export async function restoreTerminalWindows(windows?: SavedTerminalWindow[]) {
  if (!windows?.length || isMobileShell()) return;
  const claimed = new Set<string>();
  const sessions = new Set(mainSessionStore.getState().sessions.map((s) => s.id));
  const openings = windows.map((w) => {
    // Older or partially written membership must never divide a restored split between two windows.
    const ids = new Set<string>();
    for (const id of w.sessionIds) {
      const tab = terminalTabSessions(`session:${id}`);
      if (tab.ids.every((sid) => sessions.has(sid) && !claimed.has(sid))) tab.ids.forEach((sid) => ids.add(sid));
    }
    ids.forEach((id) => claimed.add(id));
    const [first] = ids;
    return moveSessions([...ids], w.activeSessionId && ids.has(w.activeSessionId) ? w.activeSessionId : first ?? null, "new", w);
  });
  await Promise.all(openings);
}

export function watchTerminalWindows() {
  const stopStore = useTerminalWindows.subscribe(({ windows }, prev) => {
    for (const w of windows) {
      if (w.activeSessionId && prev.windows.find((old) => old.id === w.id)?.activeSessionId !== w.activeSessionId)
        selectSessionLayout(w.activeSessionId, windowScope(w.id));
    }
    for (const [id, dispose] of surfaces) {
      if (windows.some((w) => w.id === id)) continue;
      surfaces.delete(id);
      dispose();
    }
  });
  const stopSessions = mainSessionStore.subscribe((next, prev) => {
    if (prev.sessions.length === next.sessions.length) return;
    const removed = prev.sessions.filter((s) => !next.sessions.some((n) => n.id === s.id) && ownerOfSession(s.id));
    if (removed.length) useTerminalWindows.getState().move(removed.map((s) => s.id), "", null);
  });
  const reap = () => {
    for (const w of useTerminalWindows.getState().windows) {
      if (w.root.ownerDocument.defaultView?.closed !== false) {
        useTerminalWindows.getState().forget(w.id);
        selectMainTab();
      }
    }
  };
  const drain = async () => {
    const count = await invoke<number>("take_window_requests");
    for (let i = 0; i < count; i++) void openWorkspaceWindow();
  };
  const subscriptions = isTauri() ? [
    listen<{ id: string; placement: WindowPlacement }>("terminal-window-geometry",
      ({ payload }) => useTerminalWindows.getState().setPlacement(payload.id, payload.placement)),
    listen<string>("workspace-window-closed", ({ payload }) => {
      useTerminalWindows.getState().forget(payload);
      selectMainTab();
    }),
    listen("workspace-window-requested", () => { void drain(); }).then((off) => { void drain(); return off; }),
  ] : [];
  const closePopups = () => {
    for (const dispose of surfaces.values()) dispose();
    surfaces.clear();
  };
  if (!isTauri()) window.addEventListener("pagehide", closePopups);
  const timer = !isTauri() ? window.setInterval(reap, 500) : undefined;
  return () => {
    window.removeEventListener("pagehide", closePopups);
    stopStore();
    stopSessions();
    clearInterval(timer);
    for (const sub of subscriptions) void sub.then((off) => off()).catch(() => {});
  };
}
