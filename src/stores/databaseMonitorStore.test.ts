// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbEndOutcome, DbServerActivity } from "@/services/database";

const db = vi.hoisted(() => ({
  dbServerActivity: vi.fn(),
  dbEndSession: vi.fn(),
  dbMonitorClose: vi.fn(async () => {}),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", async (importOriginal) => ({
  ...db,
  endTarget: (await importOriginal<typeof import("@/services/database")>()).endTarget,
}));
const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));

import { useDatabaseMonitorStore } from "./databaseMonitorStore";
import { activeTab, hostDrafts, useDatabaseStore } from "./databaseStore";
import { useSessionStore } from "./sessionStore";
import { held as heldCall } from "@/test/held";
import { serverSession } from "@/test/serverSession";

const SID = "s1";
const PG = { engine: "postgres" as const, readOnly: false, connected: true };

let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
const setVisible = (visible: boolean) => {
  visibility = visible ? "visible" : "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
};

const activity = (ids: number[] = [7]): DbServerActivity => ({ sessions: ids.map((id) => serverSession(id)), locks: [], notes: [] });
const hostSession = (id: string, status: "connected" | "disconnected" = "connected") =>
  ({ id, connectionId: "c1", connectionName: "db", status, type: "database" as const });

let tabId = "";
const opened: string[] = [];
const store = () => useDatabaseMonitorStore.getState();
const current = () => store().monitors[tabId];
const session = () => useDatabaseStore.getState().sessions[SID];
const tab = (id = tabId) => session().tabs.find((t) => t.id === id)!;
const loads = () => db.dbServerActivity.mock.calls.length;
const held = () => heldCall<DbServerActivity>(db.dbServerActivity);
const flush = () => vi.advanceTimersByTimeAsync(0);
const openMonitor = (init?: { database?: string | null }) => {
  useDatabaseStore.getState().openTool(SID, "monitor", init);
  const id = activeTab(session()).id;
  opened.push(id);
  return id;
};
const watched = async () => {
  store().watch(SID, tabId);
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  db.dbServerActivity.mockReset();
  db.dbServerActivity.mockResolvedValue(activity());
  db.dbEndSession.mockReset();
  visibility = "visible";
  useDatabaseMonitorStore.setState({ monitors: {} });
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
  useSessionStore.setState({ sessions: [hostSession(SID)], activeSessionId: SID });
  tabId = openMonitor();
});

afterEach(async () => {
  for (const id of opened.splice(0)) await store().dispose(id);
  // Dropping a database session closes it asynchronously; left to run late, it closes the next test's session.
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  await vi.waitFor(() => expect(session()).toBeUndefined());
  vi.useRealTimers();
});

describe("databaseMonitorStore polling", () => {
  it("loads at once when watched on screen, then once per interval, each timer armed only after the last load settles", async () => {
    const settle = held();
    await watched();
    expect(db.dbServerActivity).toHaveBeenCalledWith(SID);
    expect(current().loading).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loads()).toBe(1);

    settle.finish(activity([7, 8]));
    await flush();
    expect(current()).toMatchObject({ loading: false, error: null, updatedAt: Date.now() });
    expect(current().activity?.sessions.map((s) => s.id)).toEqual([7, 8]);

    store().watch(SID, tabId);
    useDatabaseStore.getState().setText(SID, "SELECT 1", tabId);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(loads()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(loads()).toBe(2);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(loads()).toBe(4);
  });

  it("keeps the last snapshot when a refresh fails, shows the error, and clears it on the next one", async () => {
    await watched();
    const first = current();
    db.dbServerActivity.mockRejectedValueOnce(new Error("connection reset by peer"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(current().activity).toBe(first.activity);
    expect(current().updatedAt).toBe(first.updatedAt);
    expect(current().error?.message).toBe("connection reset by peer");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(loads()).toBe(3);
    expect(current().error).toBeNull();
  });

  it("pauses while another tab is active, and loads at once when the tab comes back", async () => {
    await watched();
    const query = useDatabaseStore.getState().addTab(SID);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loads()).toBe(1);
    useDatabaseStore.getState().selectTab(SID, tabId);
    await flush();
    expect(loads()).toBe(2);
    expect(query).not.toBe(tabId);
  });

  it("pauses while the window is hidden, another session is active or the host is disconnected", async () => {
    await watched();
    const pausedFor = async (pause: () => void, resume: () => void) => {
      const before = loads();
      pause();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(loads()).toBe(before);
      resume();
      await flush();
      expect(loads()).toBe(before + 1);
    };
    await pausedFor(() => setVisible(false), () => setVisible(true));
    await pausedFor(
      () => useSessionStore.setState({ activeSessionId: "s2" }),
      () => useSessionStore.setState({ activeSessionId: SID }),
    );
    await pausedFor(
      () => useSessionStore.setState({ sessions: [hostSession(SID, "disconnected")] }),
      () => useSessionStore.setState({ sessions: [hostSession(SID)] }),
    );
  });

  it("arms no timer for a load that settles after the tab went off screen", async () => {
    const settle = held();
    await watched();
    setVisible(false);
    settle.finish(activity());
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loads()).toBe(1);
  });

  it("a refresh asked for during a load runs once after it, never alongside", async () => {
    const settle = held();
    await watched();
    void store().refresh(tabId);
    void store().refresh(tabId);
    await flush();
    expect(loads()).toBe(1);
    settle.finish(activity());
    await flush();
    expect(loads()).toBe(2);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(loads()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(loads()).toBe(3);
  });

  it("does nothing for a tab that is not a monitor's", async () => {
    const query = useDatabaseStore.getState().addTab(SID);
    store().watch(SID, query);
    store().watch(SID, "gone");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(db.dbServerActivity).not.toHaveBeenCalled();
    await store().refresh(query);
    expect(db.dbServerActivity).not.toHaveBeenCalled();
  });
});

describe("databaseMonitorStore settings", () => {
  it("keeps the interval, view and filter on the tab, so they are saved with it", () => {
    store().setPrefs(SID, tabId, { interval: 10, view: "locks", filter: "orders" });
    store().setPrefs(SID, tabId, { hideIdle: true });
    const prefs = { interval: 10, view: "locks", filter: "orders", hideIdle: true };
    expect(tab().tool).toEqual({ kind: "monitor", table: null, schema: null, monitor: prefs });
    expect(hostDrafts(session()).tabs.find((t) => t.id === tabId)?.tool?.monitor).toEqual(prefs);
  });

  it("with refresh Off loads only the first snapshot, also on coming back, until an interval is picked", async () => {
    store().setPrefs(SID, tabId, { interval: 0 });
    await watched();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loads()).toBe(1);
    setVisible(false);
    setVisible(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loads()).toBe(1);
    store().setPrefs(SID, tabId, { interval: 2 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(loads()).toBe(2);
  });

  it("a shorter interval replaces the armed timer instead of adding one", async () => {
    await watched();
    store().setPrefs(SID, tabId, { interval: 2 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(loads()).toBe(2);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(loads()).toBe(3);
  });
});

describe("databaseMonitorStore tabs", () => {
  it("opens one monitor per session whatever database the active tab is on", () => {
    expect(tab().database).toBeNull();
    useDatabaseStore.getState().addTab(SID, { database: "archive" });
    expect(openMonitor()).toBe(tabId);
    expect(openMonitor({ database: "archive" })).toBe(tabId);
    expect(session().tabs.filter((t) => t.tool?.kind === "monitor")).toHaveLength(1);
  });

  it("closing the last monitor tab stops its timer and closes the monitor connection", async () => {
    await watched();
    await useDatabaseStore.getState().closeTab(SID, tabId);
    expect(db.dbMonitorClose).toHaveBeenCalledTimes(1);
    expect(db.dbMonitorClose).toHaveBeenCalledWith(SID);
    expect(current()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loads()).toBe(1);
  });

  it("closes the connection only after a refresh still running, and starts none after", async () => {
    const settle = held();
    await watched();
    void store().refresh(tabId);
    const closing = useDatabaseStore.getState().closeTab(SID, tabId);
    await flush();
    expect(db.dbMonitorClose).not.toHaveBeenCalled();
    settle.finish(activity([9]));
    await closing;
    expect(db.dbMonitorClose).toHaveBeenCalledTimes(1);
    expect(db.dbMonitorClose.mock.invocationCallOrder[0]).toBeGreaterThan(db.dbServerActivity.mock.invocationCallOrder[0]);
    expect(current()).toBeUndefined();
    await store().refresh(tabId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loads()).toBe(1);
  });

  it("keeps the connection while another monitor tab of the session remains", async () => {
    const second = useDatabaseStore.getState().addTab(SID, { name: "Server monitor", tool: { kind: "monitor", table: null, schema: null } });
    opened.push(second);
    store().watch(SID, tabId);
    store().watch(SID, second);
    await flush();
    await useDatabaseStore.getState().closeTab(SID, second);
    expect(db.dbMonitorClose).not.toHaveBeenCalled();
    await useDatabaseStore.getState().closeTab(SID, tabId);
    expect(db.dbMonitorClose).toHaveBeenCalledTimes(1);
  });

  it("a monitor opened again while the last one's connection closes waits for the close before loading", async () => {
    await watched();
    let closed = () => {};
    db.dbMonitorClose.mockImplementationOnce(() => new Promise<void>((resolve) => { closed = resolve; }));
    const closing = useDatabaseStore.getState().closeTab(SID, tabId);
    await flush();
    tabId = openMonitor();
    await watched();
    expect(loads()).toBe(1);
    closed();
    await closing;
    await flush();
    expect(loads()).toBe(2);
  });
});

describe("databaseMonitorStore end", () => {
  const ended = (outcome: DbEndOutcome, workspace: { database: string | null } | null = null) => ({ outcome, workspace });
  const transactions = () => session().transactions;
  const openTransactions = () => useDatabaseStore.setState((s) => ({
    sessions: { ...s.sessions, [SID]: { ...s.sessions[SID], transactions: { "": { statements: 2, failed: false }, archive: { statements: 1, failed: false } } } },
  }));

  it("ends the listed session by its id and start, and refreshes when it was already gone", async () => {
    await watched();
    db.dbEndSession.mockResolvedValueOnce(ended("alreadyEnded"));
    expect(await store().end(tabId, serverSession(41), "terminate", PG)).toBe("alreadyEnded");
    expect(db.dbEndSession).toHaveBeenCalledWith(SID, { id: 41, started: "2026-12-05T10:00:00Z", user: "app", host: "10.0.0.4" }, "terminate");
    await flush();
    expect(loads()).toBe(2);
  });

  it("a MySQL session is matched by the user and the client host:port it was listed with", async () => {
    await watched();
    db.dbEndSession.mockResolvedValueOnce(ended("done"));
    const row = serverSession(12, { started: null, user: "shop", client: "10.0.0.9:51234" });
    await store().end(tabId, row, "cancel", { ...PG, engine: "mysql" });
    expect(db.dbEndSession).toHaveBeenCalledWith(SID, { id: 12, started: null, user: "shop", host: "10.0.0.9:51234" }, "cancel");
  });

  it("refreshes after a done end, not after one the engine can't do", async () => {
    await watched();
    db.dbEndSession.mockResolvedValueOnce(ended("done")).mockResolvedValueOnce(ended("notSupported"));
    expect(await store().end(tabId, serverSession(41), "cancel", PG)).toBe("done");
    await flush();
    expect(loads()).toBe(2);
    expect(await store().end(tabId, serverSession(41), "cancel", PG)).toBe("notSupported");
    await flush();
    expect(loads()).toBe(2);
  });

  it("ending this window's own connection drops the transaction it rolled back, and says so at once", async () => {
    await watched();
    openTransactions();
    db.dbEndSession.mockResolvedValueOnce(ended("done", { database: null }));
    await store().end(tabId, serverSession(41, { own: "workspace" }), "terminate", PG);
    expect(transactions()).toEqual({ archive: { statements: 1, failed: false } });
    expect(appToast).toHaveBeenCalledTimes(1);
    expect(appToast).toHaveBeenCalledWith("warning", expect.any(String));

    db.dbEndSession.mockResolvedValueOnce(ended("done", { database: "archive" }));
    await store().end(tabId, serverSession(42, { own: "workspace" }), "terminate", PG);
    expect(transactions()).toEqual({});
  });

  it("leaves the transactions alone when no connection of this window ended", async () => {
    await watched();
    openTransactions();
    db.dbEndSession.mockResolvedValueOnce(ended("done"));
    await store().end(tabId, serverSession(41), "terminate", PG);
    expect(Object.keys(transactions())).toEqual(["", "archive"]);
    expect(appToast).not.toHaveBeenCalled();
  });

  it("sends nothing for a greyed-out action", async () => {
    await watched();
    expect(await store().end(tabId, serverSession(41, { own: "monitor", current: true }), "terminate", PG)).toBeNull();
    expect(await store().end(tabId, serverSession(41), "terminate", { ...PG, readOnly: true })).toBeNull();
    expect(await store().end(tabId, serverSession(41), "terminate", { ...PG, connected: false })).toBeNull();
    expect(await store().end(tabId, serverSession(41), "cancel", { ...PG, engine: "mssql" })).toBeNull();
    expect(await store().end(tabId, serverSession(41, { state: "idle" }), "cancel", PG)).toBeNull();
    expect(db.dbEndSession).not.toHaveBeenCalled();
  });

  it("a failed end rejects with the error and refreshes nothing", async () => {
    await watched();
    db.dbEndSession.mockRejectedValueOnce(new Error("must be a superuser to terminate superuser process"));
    await expect(store().end(tabId, serverSession(41), "terminate", PG)).rejects.toThrow("must be a superuser");
    await flush();
    expect(loads()).toBe(1);
  });
});
