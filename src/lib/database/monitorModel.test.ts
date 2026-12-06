// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { DbServerLock, DbServerSession } from "@/services/database";
import {
  endBlocked, filterLocks, filterSessions, formatDuration, isLongRunning, MONITOR_DEFAULTS, monitorPrefs, sessionActions,
  sessionDuration, sortSessions, summarize,
} from "./monitorModel";
import { serverSession } from "@/test/serverSession";

const row = serverSession;

const lock = (session: number, object: string, mode = "RowExclusiveLock"): DbServerLock => ({ session, object, mode, granted: true, blockedBy: [] });

const ids = (rows: DbServerSession[]) => rows.map((r) => r.id);

describe("monitorPrefs", () => {
  it("defaults to every 5 s on the sessions, unfiltered, idle shown", () => {
    expect(monitorPrefs(undefined)).toEqual({ interval: 5, view: "sessions", filter: "", hideIdle: false });
    expect(MONITOR_DEFAULTS.interval).toBe(5);
  });

  it("keeps what the tab saved and drops what it can't be", () => {
    expect(monitorPrefs({ interval: 0, view: "locks", filter: "orders", hideIdle: true })).toEqual({ interval: 0, view: "locks", filter: "orders", hideIdle: true });
    expect(monitorPrefs({ interval: 7, view: "nope", filter: 3, hideIdle: "yes" } as never)).toEqual(MONITOR_DEFAULTS);
  });
});

describe("filterSessions", () => {
  const rows = [
    row(41, { user: "alice", query: "UPDATE orders SET paid = true" }),
    row(42, { user: "bob", database: "billing", state: "idle", query: null }),
    row(43, { client: "192.168.1.9", application: "Voltius", state: "idleInTransaction" }),
  ];

  it("matches id, user, database, client, application, state and query, any case", () => {
    expect(ids(filterSessions(rows, { filter: "ORDERS", hideIdle: false }))).toEqual([41]);
    expect(ids(filterSessions(rows, { filter: "42", hideIdle: false }))).toEqual([42]);
    expect(ids(filterSessions(rows, { filter: "billing", hideIdle: false }))).toEqual([42]);
    expect(ids(filterSessions(rows, { filter: "192.168", hideIdle: false }))).toEqual([43]);
    expect(ids(filterSessions(rows, { filter: "voltius", hideIdle: false }))).toEqual([43]);
    expect(ids(filterSessions(rows, { filter: "idle", hideIdle: false }))).toEqual([42, 43]);
    expect(ids(filterSessions(rows, { filter: "  ", hideIdle: false }))).toEqual([41, 42, 43]);
  });

  it("matches the state as shown when given its label", () => {
    const label = (state: string) => ({ idleInTransaction: "Idle in transaction", idle: "Idle" } as Record<string, string>)[state] ?? state;
    expect(ids(filterSessions(rows, { filter: "in transaction", hideIdle: false }))).toEqual([]);
    expect(ids(filterSessions(rows, { filter: "in transaction", hideIdle: false }, label))).toEqual([43]);
    expect(ids(filterSessions(rows, { filter: "idleintransaction", hideIdle: false }, label))).toEqual([43]);
  });

  it("hides idle sessions but never one idle in a transaction, which holds its locks", () => {
    expect(ids(filterSessions(rows, { filter: "", hideIdle: true }))).toEqual([41, 43]);
  });
});

describe("filterLocks", () => {
  it("matches the session, the object and the mode", () => {
    const locks = [lock(41, "public.orders"), lock(43, "public.users", "AccessShareLock")];
    expect(filterLocks(locks, "orders").map((l) => l.session)).toEqual([41]);
    expect(filterLocks(locks, "43").map((l) => l.session)).toEqual([43]);
    expect(filterLocks(locks, "accessshare").map((l) => l.session)).toEqual([43]);
    expect(filterLocks(locks, "")).toEqual(locks);
  });
});

describe("sortSessions", () => {
  it("puts the longest running first and idle sessions and background threads last", () => {
    const sorted = sortSessions([
      row(1, { state: "idle", runningMs: 900_000 }),
      row(2, { runningMs: 2_000 }),
      row(3, { state: "background", runningMs: 9_000_000 }),
      row(4, { state: "waiting", runningMs: 30_000 }),
      row(5, { runningMs: null }),
      row(6, { state: "idleInTransaction", runningMs: 10, transactionMs: 60_000 }),
    ]);
    expect(ids(sorted)).toEqual([6, 4, 2, 5, 3, 1]);
  });

  it("breaks ties by id and leaves the input as it was", () => {
    const rows = [row(9), row(3)];
    expect(ids(sortSessions(rows))).toEqual([3, 9]);
    expect(ids(rows)).toEqual([9, 3]);
  });
});

describe("durations", () => {
  it("counts an idle transaction from its start", () => {
    expect(sessionDuration(row(1, { state: "idleInTransaction", runningMs: 5, transactionMs: 70_000 }))).toBe(70_000);
    expect(sessionDuration(row(1, { state: "idleInTransaction", runningMs: 5, transactionMs: null }))).toBe(5);
    expect(sessionDuration(row(1, { runningMs: 8, transactionMs: 70_000 }))).toBe(8);
  });

  it("flags a minute or more, never on an idle session or a background thread", () => {
    expect(isLongRunning(row(1, { runningMs: 60_000 }))).toBe(true);
    expect(isLongRunning(row(1, { runningMs: 59_999 }))).toBe(false);
    expect(isLongRunning(row(1, { state: "idleInTransaction", runningMs: 1, transactionMs: 120_000 }))).toBe(true);
    expect(isLongRunning(row(1, { state: "idle", runningMs: 3_600_000 }))).toBe(false);
    expect(isLongRunning(row(1, { state: "background", runningMs: 3_600_000 }))).toBe(false);
    expect(isLongRunning(row(1, { runningMs: null }))).toBe(false);
  });

  it("formats from milliseconds up to days, two units at most", () => {
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(-4)).toBe("0ms");
    expect(formatDuration(350.7)).toBe("350ms");
    expect(formatDuration(42_900)).toBe("42s");
    expect(formatDuration(185_000)).toBe("3m 5s");
    expect(formatDuration(7_800_000)).toBe("2h 10m");
    expect(formatDuration(356_400_000)).toBe("4d 3h");
  });
});

describe("summarize", () => {
  it("counts active, idle (in a transaction too), waiting and blocked sessions", () => {
    expect(summarize([
      row(1),
      row(2, { state: "idle" }),
      row(3, { state: "idleInTransaction" }),
      row(4, { state: "waiting", blockedBy: [3] }),
      row(5, { blockedBy: [3] }),
      row(6, { state: "background" }),
    ])).toEqual({ total: 6, active: 2, idle: 2, waiting: 1, blocked: 2 });
    expect(summarize([])).toEqual({ total: 0, active: 0, idle: 0, waiting: 0, blocked: 0 });
  });
});

describe("session actions", () => {
  const pg = { engine: "postgres" as const, readOnly: false, connected: true };
  const R = "database.tools.monitor.reason";

  it("allows Cancel and End on another client's session", () => {
    expect(sessionActions(row(1), pg)).toEqual({ cancel: null, terminate: null, workspace: false });
  });

  it("greys both out on a read-only host", () => {
    expect(sessionActions(row(1), { ...pg, readOnly: true })).toEqual({
      cancel: "database.tools.reason.readOnly", terminate: "database.tools.reason.readOnly", workspace: false,
    });
  });

  it("greys both out while the host is disconnected", () => {
    expect(sessionActions(row(1), { ...pg, connected: false })).toEqual({
      cancel: "database.tools.reason.disconnected", terminate: "database.tools.reason.disconnected", workspace: false,
    });
  });

  it("never offers either on the monitor's own connection", () => {
    for (const ctx of [pg, { ...pg, readOnly: true }, { ...pg, connected: false }, { ...pg, engine: "mssql" as const }]) {
      expect(sessionActions(row(1, { own: "monitor", current: true }), ctx)).toMatchObject({
        cancel: `${R}.ownConnection`, terminate: `${R}.ownConnection`,
      });
    }
  });

  it("greys Cancel out on SQL Server, which can only end the whole session", () => {
    expect(sessionActions(row(1), { ...pg, engine: "mssql" })).toEqual({
      cancel: `${R}.wholeSessionOnly`, terminate: null, workspace: false,
    });
    for (const engine of ["mysql", "mariadb"] as const) expect(endBlocked(row(1), "cancel", { ...pg, engine })).toBeNull();
  });

  it("greys Cancel out with nothing running, and both on a server thread", () => {
    for (const state of ["idle", "idleInTransaction"] as const) {
      expect(sessionActions(row(1, { state }), pg)).toEqual({ cancel: `${R}.notRunning`, terminate: null, workspace: false });
    }
    expect(sessionActions(row(1, { state: "background" }), pg)).toEqual({
      cancel: `${R}.serverThread`, terminate: `${R}.serverThread`, workspace: false,
    });
    for (const state of ["waiting", "other"] as const) {
      expect(sessionActions(row(1, { state }), pg)).toEqual({ cancel: null, terminate: null, workspace: false });
    }
  });

  it("greys both out on a session that already ended", () => {
    expect(sessionActions(row(1), pg, true)).toEqual({
      cancel: "database.tools.monitor.outcome.alreadyEnded", terminate: "database.tools.monitor.outcome.alreadyEnded", workspace: false,
    });
  });

  it("allows both on one of this window's query tabs, flagged for the confirmation", () => {
    expect(sessionActions(row(1, { own: "workspace" }), pg)).toEqual({ cancel: null, terminate: null, workspace: true });
  });
});
