// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";

const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));

import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useLockNudgeStore } from "@/stores/lockNudgeStore";
import { useNotificationStore } from "@/stores/notificationStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";
import type { TerminalSession } from "@/types";
import { closeSessionTabs } from "./closeSession";

const session = (id: string, locked = false): TerminalSession => ({
  id, connectionId: "db", connectionName: id, status: "connected", type: "database", locked,
});

const dbSession = (transactions: Record<string, number>) => ({ transactions, databases: null, tabs: [] }) as unknown as DbSessionState;

const ids = () => useSessionStore.getState().sessions.map((s) => s.id);

describe("closeSessionTabs with open transactions", () => {
  beforeEach(() => {
    appToast.mockClear();
    useSessionStore.setState({
      sessions: [session("tx"), session("plain"), session("locked", true)],
      activeSessionId: "tx",
      disconnect: vi.fn(async () => {}),
    });
    useLayoutStore.setState({ splitTabs: [], titlebarOrder: [], pinnedKeys: [], root: null, activeSplitTabId: null, splitTabActive: false });
    useDatabaseStore.setState({ sessions: { tx: dbSession({ "": 2 }), plain: dbSession({}), locked: dbSession({}) } });
    useNotificationStore.setState({ toasts: [] });
    useLockNudgeStore.setState({ nonce: 0, ids: [] });
    useTransactionCloseStore.setState({ pending: null });
  });

  test("keeps a session with an open transaction and asks about it, closing the others", () => {
    expect(closeSessionTabs(["tx", "plain"])).toMatchObject({ closed: ["plain"], kept: ["tx"] });
    expect(ids()).toEqual(["tx", "locked"]);
    expect(useTransactionCloseStore.getState().pending).toEqual(["tx"]);
    expect(useLockNudgeStore.getState().nonce).toBe(0);
  });

  test("a locked session still nudges, a transaction-guarded one does not", () => {
    closeSessionTabs(["tx", "locked"], { reportKept: true });
    expect(useLockNudgeStore.getState()).toMatchObject({ nonce: 1, ids: ["locked"] });
    expect(useTransactionCloseStore.getState().pending).toEqual(["tx"]);
    expect(useNotificationStore.getState().toasts).toHaveLength(1);
  });

  test("force closes it, dropping its transaction without a toast", () => {
    expect(closeSessionTabs(["tx"], { force: true })).toMatchObject({ closed: ["tx"], kept: [] });
    expect(ids()).toEqual(["plain", "locked"]);
    expect(useTransactionCloseStore.getState().pending).toBeNull();
    expect(useDatabaseStore.getState().sessions.tx.transactions).toEqual({});
    expect(appToast).not.toHaveBeenCalled();
  });
});
