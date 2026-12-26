// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleNewWindowShortcut, moveTerminalTab, openWorkspaceWindow, restoreTerminalWindows, watchTerminalWindows } from "./terminalWindows";
import * as containerExec from "./containerExec";
import { openContainerExec } from "./execSession";
import { joinTeamSessionAndOpenTab } from "./teamSessionJoin";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { mainSessionStore, useSessionStore } from "@/stores/sessionStore";
import { getPaneSessionIds, mainLayoutStore, useLayoutStore, type SplitNode } from "@/stores/layoutStore";
import { useTerminalWindows } from "@/stores/terminalWindowStore";
import { readTerminalWindows } from "@/stores/terminalWindowState";
import { disposeWindowScope, interactionWindow, runInWindow, windowScope } from "@/stores/workspaceWindowScope";
import { surfaceSessions } from "./tabActivation";
import { mainUIStore, useUIStore } from "@/stores/uiStore";
import { useVaultStore } from "@/stores/vaultStore";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn().mockResolvedValue(null), isTauri: () => false, Channel: class {} }));
vi.mock("./appToast", () => ({ appToast: vi.fn() }));

let stop: () => void;
function popup() {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const win = iframe.contentWindow!;
  win.document.body.innerHTML = '<div id="root"></div>';
  Object.defineProperty(win, "closed", { value: false, configurable: true });
  vi.spyOn(win, "close").mockImplementation(() => { Object.defineProperty(win, "closed", { value: true }); });
  vi.spyOn(win, "focus").mockImplementation(() => {});
  return win;
}
const windows = () => useTerminalWindows.getState().windows;
beforeEach(() => {
  vi.spyOn(window, "open").mockImplementation(popup);
  mainSessionStore.setState({ sessions: ["a", "b", "c"].map((id) =>
    ({ id, connectionId: "local", connectionName: id, status: "connected" as const, type: "local" as const })), activeSessionId: "a" });
  mainLayoutStore.getState().hydrate({ splitTabs: [], activeSplitTabId: null, splitTabActive: false, titlebarOrder: [] });
  mainUIStore.setState({ activeNav: "hosts", sftpPanelOpen: false });
  stop = watchTerminalWindows();
});
afterEach(() => {
  for (const w of windows()) useTerminalWindows.getState().forget(w.id);
  stop();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("desktop workspace windows", () => {
  it("moves an entire split without recreating sessions and keeps edits out of the main split", async () => {
    const original = mainSessionStore.getState().sessions;
    mainLayoutStore.getState().createSplitTab("a", "b", "right");
    const tab = mainLayoutStore.getState().splitTabs[0];
    await moveTerminalTab("session:a", "new");
    const [w] = windows();
    expect(w.sessionIds).toEqual(["a", "b"]);
    expect(mainSessionStore.getState().sessions).toBe(original);
    expect(mainSessionStore.getState().activeSessionId).toBe("c");
    const local = useLayoutStore.forWindow(windowScope(w.id)).getState();
    local.setRatio(tab.root.id, 0.7);
    expect((mainLayoutStore.getState().splitTabs[0].root as SplitNode).ratio).toBe(0.7);
    expect(mainLayoutStore.getState().splitTabActive).toBe(false);
    await moveTerminalTab(`split:${tab.id}`, "main");
    expect(windows()[0].sessionIds).toEqual([]);
    expect(mainSessionStore.getState().sessions).toBe(original);
    expect(mainLayoutStore.getState().activeSplitTabId).toBe(tab.id);
  });

  it("restores ten separate Vault or SFTP windows, including windows with no terminals", async () => {
    const input = Array.from({ length: 10 }, (_, i) => ({ id: crypto.randomUUID(), sessionIds: i ? [] : ["a"],
      activeSessionId: i ? null : "a", view: { activeNav: "snippets" as const, lastPageNav: "snippets" as const,
        sftpPanelOpen: i % 2 === 0, homeView: false, selectedVaultIds: [`vault-${i}`],
        rightPanelOpen: i % 3 === 0, rightPanelSection: "history", rightPanelWidth: 350 + i, hostPanelPinned: i === 1,
        sideTabWidth: 200 + i, sideTabCollapsed: i % 2 === 1, hostTreeOpen: i % 2 === 0, hostTreeWidth: 300 + i },
      placement: { monitor: `display-${i}`, monitorX: -1920, monitorY: 0, x: 20, y: 30, width: 800, height: 600, maximized: false } }));
    const saved = readTerminalWindows(JSON.parse(JSON.stringify(input)), new Set(["a"]));
    await restoreTerminalWindows(saved);
    expect(windows()).toHaveLength(10);
    for (const entry of input) {
      const w = windows().find((w) => w.id === entry.id)!;
      expect(w.view).toEqual(entry.view);
      expect(w.placement).toEqual(entry.placement);
      const scope = windowScope(w.id);
      expect(useUIStore.forWindow(scope).getState().sftpPanelOpen).toBe(entry.view.sftpPanelOpen);
      expect(useUIStore.forWindow(scope).getState().rightPanelWidth).toBe(entry.view.rightPanelWidth);
      expect(useUIStore.forWindow(scope).getState().sideTabWidth).toBe(entry.view.sideTabWidth);
      expect(useUIStore.forWindow(scope).getState().sideTabCollapsed).toBe(entry.view.sideTabCollapsed);
      expect(useUIStore.forWindow(scope).getState().hostTreeOpen).toBe(entry.view.hostTreeOpen);
      expect(useUIStore.forWindow(scope).getState().hostTreeWidth).toBe(entry.view.hostTreeWidth);
      expect(useVaultStore.forWindow(scope).getState().selectedVaultIds).toEqual(entry.view.selectedVaultIds);
    }
    const first = windowScope(input[0].id);
    useUIStore.forWindow(first).getState().setActiveNav("members");
    useVaultStore.getState().applyTeamNames({ "vault-0": "Invited team" });
    expect(useVaultStore.forWindow(first).getState().selectedVaultIds).toEqual(["vault-0"]);
    expect(useUIStore.forWindow(windowScope(input[1].id)).getState().activeNav).toBe("snippets");
    expect(mainUIStore.getState().activeNav).not.toBe("members");
  });

  it("assigns a terminal opened from another window to that window and guards against blocked popups", async () => {
    await openWorkspaceWindow();
    const [w] = windows();
    const button = w.root.ownerDocument.createElement("button");
    w.root.appendChild(button);
    let id = "";
    button.onclick = () => { id = useSessionStore.getState().beginLocalSession("/bin/bash"); };
    button.click();
    expect(windows()[0].sessionIds).toEqual([id]);
    expect(mainSessionStore.getState().activeSessionId).toBe("a");
    vi.mocked(window.open).mockReturnValue(null);
    await moveTerminalTab("session:b", "new");
    expect(windows()).toHaveLength(1);
    expect(mainSessionStore.getState().sessions.some((s) => s.id === "b")).toBe(true);
    expect(windows()[0].sessionIds).toEqual([id]);
  });

  it("restores web tabs that were opened from a secondary Vault in their own window", async () => {
    const id = crypto.randomUUID();
    mainSessionStore.setState({ sessions: [{ id: "web", type: "web", connectionId: "dashboard",
      connectionName: "Dashboard", webUrl: "https://example.com", status: "connected" }] });
    await restoreTerminalWindows([{ id, sessionIds: ["web"], activeSessionId: "web" }]);
    expect(useSessionStore.forWindow(windowScope(id)).getState().activeSessionId).toBe("web");
    expect(mainSessionStore.getState().activeSessionId).toBeNull();
  });

  it("opens a container in the window that requested it after the backend responds", async () => {
    await openWorkspaceWindow();
    const [w] = windows();
    const button = w.root.appendChild(w.root.ownerDocument.createElement("button"));
    let connected!: () => void;
    vi.spyOn(containerExec, "containerExecOpen").mockImplementation(() => new Promise<void>((resolve) => { connected = resolve; }));
    let opened!: Promise<string>;
    button.onclick = () => { opened = openContainerExec("a", { kind: "lxc", vmid: 101 }, "Container 101"); };
    button.click();
    expect(windows()[0].sessionIds).toEqual([]);
    connected();
    const id = await opened;
    expect(windows()[0]).toMatchObject({ sessionIds: [id], activeSessionId: id });
    expect(mainSessionStore.getState().activeSessionId).toBe("a");
    expect(mainSessionStore.getState().sessions.find((s) => s.id === id)?.status).toBe("connected");
  });

  it("opens sessions started after an await as a split in the window that asked", async () => {
    await openWorkspaceWindow();
    const [w] = windows();
    const scope = windowScope(w.id);
    const button = w.root.appendChild(w.root.ownerDocument.createElement("button"));
    let done!: Promise<void>;
    button.onclick = () => {
      const origin = interactionWindow();
      done = Promise.resolve().then(() => {
        const ids = runInWindow(origin, () => ["/bin/bash", "/bin/zsh"].map((shell) => useSessionStore.getState().beginLocalSession(shell)));
        surfaceSessions(ids, origin);
      });
    };
    button.click();
    await done;
    const [first, second] = windows()[0].sessionIds;
    expect(windows()[0].activeSessionId).toBe(first);
    const layout = useLayoutStore.forWindow(scope).getState();
    expect(layout.splitTabActive).toBe(true);
    expect(getPaneSessionIds(layout.root)).toEqual([first, second]);
    expect(useUIStore.forWindow(scope).getState().activeNav).toBe("terminal");
    expect(mainLayoutStore.getState().splitTabActive).toBe(false);
    expect(mainUIStore.getState().activeNav).toBe("hosts");
    expect(mainSessionStore.getState().activeSessionId).toBe("a");
  });

  it("opens one window per press of its shortcut and leaves other chords alone", async () => {
    const chord = (init: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: "N", ctrlKey: true, shiftKey: true, ...init });
    expect(handleNewWindowShortcut(chord())).toBe(true);
    expect(handleNewWindowShortcut(chord({ repeat: true }))).toBe(true);
    expect(handleNewWindowShortcut(new KeyboardEvent("keyup", { key: "N", ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(handleNewWindowShortcut(chord({ shiftKey: false, altKey: true, key: "n" }))).toBe(false);
    await vi.waitFor(() => expect(windows()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(windows()).toHaveLength(1);
  });

  it("pins work to a window only while that window is open", async () => {
    await openWorkspaceWindow();
    const scope = windowScope(windows()[0].id);
    expect(runInWindow(scope, () => interactionWindow())).toBe(scope);
    expect(interactionWindow()).toBeUndefined();
    disposeWindowScope(scope!.id);
    expect(runInWindow(scope, () => interactionWindow())).toBeUndefined();
  });

  it("joins a shared session from a secondary Vault without navigating the main window", async () => {
    await openWorkspaceWindow();
    const [w] = windows();
    const ui = useUIStore.forWindow(windowScope(w.id));
    ui.getState().setSftpPanelOpen(true);
    vi.spyOn(useTeamSessionStore.getState(), "joinSession").mockResolvedValue("shared");
    const button = w.root.appendChild(w.root.ownerDocument.createElement("button"));
    let joined!: Promise<string>;
    button.onclick = () => { joined = joinTeamSessionAndOpenTab({ sessionId: "invite", connectionName: "Shared" }); };
    button.click();
    await joined;
    expect(windows()[0]).toMatchObject({ sessionIds: ["shared"], activeSessionId: "shared" });
    expect(ui.getState()).toMatchObject({ activeNav: "terminal", sftpPanelOpen: false });
    expect(mainSessionStore.getState().activeSessionId).toBe("a");
    expect(mainUIStore.getState().activeNav).toBe("hosts");
  });

  it("lets a secondary window find sessions open elsewhere while it keeps its own tabs and active tab", async () => {
    await moveTerminalTab("session:a", "new");
    const [w] = windows();
    const button = w.root.appendChild(w.root.ownerDocument.createElement("button"));
    let found: string[] = [];
    let active: string | null = null;
    button.onclick = () => {
      found = useSessionStore.getState().sessions.map((s) => s.id);
      active = useSessionStore.getState().activeSessionId;
    };
    button.click();
    expect(found).toEqual(["a", "b", "c"]);
    expect(active).toBe("a");
    expect(useSessionStore.forWindow(windowScope(w.id)).getState().activeSessionId).toBe("a");
    expect(mainSessionStore.getState().activeSessionId).not.toBe("a");
  });

  it("moves only the displayed group members and preserves the selected member", async () => {
    await moveTerminalTab("session:a", "new", ["a", "b"]);
    expect(windows()[0]).toMatchObject({ sessionIds: ["a", "b"], activeSessionId: "a" });
    expect(mainSessionStore.getState().activeSessionId).toBe("c");
  });

  it("persists preferences changed in another window while keeping each window's panel independent", async () => {
    await openWorkspaceWindow();
    await openWorkspaceWindow();
    const [first, second] = windows().map((w) => useUIStore.forWindow(windowScope(w.id)));
    first.getState().markChangelogSeen("0.42.0");
    first.getState().setSettingsSection("terminal");
    second.getState().setTerminalKeysDrawerTab("fn");
    first.getState().setRightPanelSection("history");
    for (const store of [mainUIStore, first, second]) {
      expect(store.getState()).toMatchObject({ lastSeenChangelogVersion: "0.42.0", settingsSection: "terminal", terminalKeysDrawerTab: "fn" });
    }
    expect(JSON.parse(localStorage.getItem("voltius-ui")!).state.lastSeenChangelogVersion).toBe("0.42.0");
    expect(second.getState().rightPanelSection).not.toBe("history");
  });

  it("keeps loaded stylesheets in place when another stylesheet is inserted, edited or removed", async () => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/theme.css";
    const style = document.createElement("style");
    document.head.append(link);
    try {
      await openWorkspaceWindow();
      const head = windows()[0].root.ownerDocument.head;
      const copy = head.querySelector('link[href="/theme.css"]');
      expect(copy).toBeTruthy();
      style.textContent = ".cm-editor { color: red }";
      document.head.insertBefore(style, link);
      await Promise.resolve();
      expect(head.querySelector("style")?.nextElementSibling).toBe(copy);
      style.textContent = ".cm-editor { color: blue }";
      await Promise.resolve();
      expect(head.querySelector("style")?.textContent).toBe(style.textContent);
      style.remove();
      await Promise.resolve();
      expect(head.querySelector("style")).toBeNull();
      expect(head.querySelector("link")).toBe(copy);
    } finally {
      link.remove();
      style.remove();
    }
  });

  it("brings the remaining split forward in the source window after moving its active split out", async () => {
    const sessions = mainSessionStore.getState().sessions;
    mainSessionStore.setState({ sessions: [...sessions, { ...sessions[2], id: "d" }] });
    const layout = mainLayoutStore.getState();
    layout.createSplitTab("a", "b", "right");
    layout.createSplitTab("c", "d", "bottom");
    const [remaining, moving] = mainLayoutStore.getState().splitTabs;
    await moveTerminalTab(`split:${remaining.id}`, "new");
    const [source] = windows();
    await moveTerminalTab(`split:${moving.id}`, source.id);
    await moveTerminalTab(`split:${moving.id}`, "new");
    expect(useLayoutStore.forWindow(windowScope(source.id)).getState().activeSplitTabId).toBe(remaining.id);
    expect(windows().find((w) => w.id === source.id)?.activeSessionId).toBe("a");
  });
});
