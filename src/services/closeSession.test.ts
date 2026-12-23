// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));

import { useDatabaseStore, watchSessionConnections, type DbSessionState } from "@/stores/databaseStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useLockNudgeStore } from "@/stores/lockNudgeStore";
import { setDatabaseCloseGuard, useMobileNavStore } from "@/stores/mobileNavStore";
import type { MobileScreen } from "@/stores/mobileNavCore";
import { useNotificationStore } from "@/stores/notificationStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";
import { useUnsavedCloseStore } from "@/stores/unsavedCloseStore";
import { useEditorStore } from "@/stores/editorStore";
import { twoPaneSplit } from "@/test/splitTab";
import type { TerminalSession } from "@/types";
import { closeSessionTabs, closeSplitTabSessions, holdQuitForTransactions, holdsTransactions } from "./closeSession";

const session = (id: string, locked = false): TerminalSession => ({
  id, connectionId: "db", connectionName: id, status: "connected", type: "database", locked,
});

const dbSession = (transactions: Record<string, number>) => ({ transactions, databases: null, tabs: [] }) as unknown as DbSessionState;

const ids = (): string[] => useSessionStore.getState().sessions.map((s) => s.id);
const pending = (): string[] | null => useTransactionCloseStore.getState().pending;

const disconnect = vi.fn(async () => {});

function setup(sessions: TerminalSession[], transactions: Record<string, Record<string, number>>): void {
  useSessionStore.setState({ sessions, activeSessionId: sessions[0]?.id ?? null, disconnect });
  useDatabaseStore.setState({
    sessions: Object.fromEntries(sessions.map((s) => [s.id, dbSession(transactions[s.id] ?? {})])),
    close: vi.fn(async () => {}),
  });
}

let stopWatching = (): void => {};
beforeAll(() => {
  stopWatching = watchSessionConnections();
});
afterAll(() => stopWatching());

beforeEach(() => {
  appToast.mockClear();
  disconnect.mockClear();
  useLayoutStore.setState({ splitTabs: [], titlebarOrder: [], pinnedKeys: [], root: null, activeSplitTabId: null, splitTabActive: false });
  useNotificationStore.setState({ toasts: [] });
  useLockNudgeStore.setState({ nonce: 0, ids: [] });
  useTransactionCloseStore.setState({ pending: null, quit: false });
  setup([session("tx"), session("plain"), session("locked", true)], { tx: { "": 2 } });
});

describe("closeSessionTabs with open transactions", () => {
  test("keeps a session with an open transaction and asks about it, closing the others", () => {
    expect(closeSessionTabs(["tx", "plain"])).toMatchObject({ closed: ["plain"], kept: ["tx"], asked: ["tx"] });
    expect(ids()).toEqual(["tx", "locked"]);
    expect(pending()).toEqual(["tx"]);
    expect(useLockNudgeStore.getState().nonce).toBe(0);
  });

  test("a locked session still nudges, a transaction-guarded one does not", () => {
    closeSessionTabs(["tx", "locked"], { reportKept: true });
    expect(useLockNudgeStore.getState()).toMatchObject({ nonce: 1, ids: ["locked"] });
    expect(pending()).toEqual(["tx"]);
    expect(useNotificationStore.getState().toasts).toHaveLength(1);
  });

  test("force closes it, dropping its transaction without a toast", () => {
    expect(closeSessionTabs(["tx"], { force: true })).toMatchObject({ closed: ["tx"], kept: [], asked: [] });
    expect(ids()).toEqual(["plain", "locked"]);
    expect(pending()).toBeNull();
    expect(useDatabaseStore.getState().sessions.tx.transactions).toEqual({});
    expect(appToast).not.toHaveBeenCalled();
  });
});

describe("closeSplitTabSessions with a pane in a transaction", () => {
  beforeEach(() => {
    setup([session("x"), session("p1s"), session("p2s")], { p1s: { "": 1 } });
    useSessionStore.setState({ activeSessionId: "p2s" });
    useLayoutStore.getState().hydrate({ splitTabs: [twoPaneSplit], activeSplitTabId: "T", splitTabActive: true, titlebarOrder: ["session:x", "split:T"], pinnedKeys: [] });
  });

  test("keeps that pane as the active tab in the split's place and asks about it", () => {
    expect(closeSplitTabSessions("T")).toMatchObject({ closed: ["p2s"], kept: ["p1s"], asked: ["p1s"] });
    expect(useLayoutStore.getState().splitTabs).toEqual([]);
    expect(useLayoutStore.getState().titlebarOrder).toEqual(["session:x", "session:p1s"]);
    expect(useSessionStore.getState().activeSessionId).toBe("p1s");
    expect(pending()).toEqual(["p1s"]);
    expect(useNotificationStore.getState().toasts).toHaveLength(0);
  });

  test("a forced close after the confirm takes the pane's tab away", () => {
    closeSplitTabSessions("T");
    closeSessionTabs(["p1s"], { force: true });
    expect(ids()).toEqual(["x"]);
    expect(useLayoutStore.getState().titlebarOrder).not.toContain("session:p1s");
  });
});

describe("mobile back from a database screen", () => {
  const screen = (sessionId: string): MobileScreen => ({ kind: "database", sessionId, connectionId: "db" });

  beforeEach(() => {
    setDatabaseCloseGuard(holdsTransactions);
    useMobileNavStore.setState({ tab: "hosts", stack: [screen("tx")], sheet: null });
  });

  test("the header back keeps the screen and the session, and asks", () => {
    useMobileNavStore.getState().pop();
    expect(useMobileNavStore.getState().stack).toEqual([screen("tx")]);
    expect(ids()).toContain("tx");
    expect(disconnect).not.toHaveBeenCalled();
    expect(pending()).toEqual(["tx"]);
  });

  test("hardware and predictive back count as handled without leaving", () => {
    expect(useMobileNavStore.getState().back()).toBe(true);
    expect(useMobileNavStore.getState().stack).toEqual([screen("tx")]);
    expect(pending()).toEqual(["tx"]);
  });

  test("switching tabs away from it asks too", () => {
    useMobileNavStore.getState().setTab("terminal");
    expect(useMobileNavStore.getState()).toMatchObject({ tab: "hosts", stack: [screen("tx")] });
    expect(pending()).toEqual(["tx"]);
  });

  test("a screen without an open transaction leaves and disconnects as before", () => {
    useMobileNavStore.setState({ stack: [screen("plain")] });
    useMobileNavStore.getState().pop();
    expect(useMobileNavStore.getState().stack).toEqual([]);
    expect(disconnect).toHaveBeenCalledWith("plain");
    expect(pending()).toBeNull();
  });
});

describe("quitting with an open transaction", () => {
  test("holds the quit and asks to roll back every open transaction", () => {
    setup([session("tx"), session("other"), session("plain")], { tx: { "": 1 }, other: { shop: 3 } });
    expect(holdQuitForTransactions()).toBe(true);
    expect(useTransactionCloseStore.getState()).toMatchObject({ pending: ["tx", "other"], quit: true });
  });

  test("lets the quit through when no transaction is open", () => {
    setup([session("plain")], {});
    expect(holdQuitForTransactions()).toBe(false);
    expect(pending()).toBeNull();
  });
});

describe("closing a local command tab", () => {
  test("disconnects even after the command failed and the session is in error state", () => {
    const failed: TerminalSession = { id: "sftp", connectionId: "local", connectionName: "sftp", status: "error", type: "local", localCommand: "/usr/bin/sftp" };
    setup([failed], {});
    closeSessionTabs(["sftp"]);
    expect(disconnect).toHaveBeenCalledWith("sftp");
  });
});

describe("closing with unsaved edits in an editor pane", () => {
  const terminal: TerminalSession = { id: "term", connectionId: "web1", connectionName: "web1", status: "connected", type: "ssh" };
  const editor: TerminalSession = { id: "ed", connectionId: "web1", connectionName: "web1", status: "connected", type: "editor", editorFor: "term" };

  beforeEach(() => {
    useUnsavedCloseStore.setState({ pending: null });
    useEditorStore.setState({ tabs: [], activeTabId: null, paneActive: {} });
    setup([terminal, editor], {});
    const doc = useEditorStore.getState().openDoc({ sftpId: "s", path: "/etc/nginx/nginx.conf", hostLabel: "web1", autoSave: false, pane: "ed" });
    useEditorStore.getState().setDirty(doc, true);
  });

  test("keeps the pane, or the terminal it belongs to, and asks", () => {
    expect(closeSessionTabs(["term"])).toMatchObject({ closed: [], kept: ["term", "ed"], asked: ["term", "ed"] });
    expect(closeSessionTabs(["ed"])).toMatchObject({ closed: [], kept: ["ed"], asked: ["ed"] });
    expect(ids()).toEqual(["term", "ed"]);
    expect(useUnsavedCloseStore.getState().pending).toEqual(["term", "ed"]);
  });

  test("a forced close takes the terminal, its editor pane and the pane's tabs", () => {
    closeSessionTabs(["term"], { force: true });
    expect(ids()).toEqual([]);
    expect(useEditorStore.getState().tabs).toEqual([]);
  });

  test("a terminal that goes away on its own leaves a pane with unsaved edits open", async () => {
    useSessionStore.getState().removeSession("term");
    await Promise.resolve();
    expect(ids()).toEqual(["ed"]);
    useEditorStore.getState().setDirty(useEditorStore.getState().tabs[0].id, false);
    useSessionStore.setState({ sessions: [...useSessionStore.getState().sessions] });
    await Promise.resolve();
    expect(ids()).toEqual([]);
  });

  test("closes at once when nothing is unsaved", () => {
    useEditorStore.getState().setDirty(useEditorStore.getState().tabs[0].id, false);
    expect(closeSessionTabs(["ed"])).toMatchObject({ closed: ["ed"], asked: [] });
    expect(ids()).toEqual(["term"]);
  });
});
