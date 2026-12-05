// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

const t = vi.hoisted(() => (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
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
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({
  default: ({ title, children }: { title?: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

import type { Connection, DatabaseEngine, DatabaseSettings } from "@/types";
import type { DbEndOutcome, DbServerActivity } from "@/services/database";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseMonitorStore } from "@/stores/databaseMonitorStore";
import { useSessionStore } from "@/stores/sessionStore";
import { serverSession } from "@/test/serverSession";
import { toolTabHeading } from "../ToolTabView";
import { MonitorTool } from "./MonitorTool";

const SID = "s1";
const M = "database.tools.monitor";

Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });

const ended = (outcome: DbEndOutcome) => ({ outcome, workspace: null });

const activity = (): DbServerActivity => ({
  sessions: [
    serverSession(8, { user: "bob", state: "idle", query: null, runningMs: null }),
    serverSession(9, { user: "carol", state: "waiting", blockedBy: [7], wait: "Lock: relation" }),
    serverSession(7, { user: "alice", query: "UPDATE orders\n  SET paid = true", runningMs: 90_000 }),
    serverSession(10, { own: "monitor", query: "SELECT * FROM pg_stat_activity" }),
    serverSession(11, { own: "workspace", query: "SELECT pg_sleep(60)" }),
  ],
  locks: [
    { session: 9, object: "public.orders", mode: "RowExclusiveLock", granted: false, blockedBy: [7] },
    { session: 7, object: "public.orders", mode: "RowExclusiveLock", granted: true, blockedBy: [] },
  ],
  notes: [{ kind: "queryTextHidden" }, { kind: "locksSummaryOnly" }],
});

const host = (engine: DatabaseEngine, settings: Partial<DatabaseSettings> = {}) =>
  ({ id: "c1", name: "crm", host: "db", port: 5432, connection_type: "database", database: { engine, ...settings } }) as unknown as Connection;

function Tool({ layout, settings, connected }: { layout: "desktop" | "mobile"; settings: Partial<DatabaseSettings>; connected: boolean }) {
  const session = useDbSession(SID);
  if (!session) return null;
  return (
    <MonitorTool
      sessionId={SID}
      session={session}
      tab={activeTab(session)}
      connection={host(session.engine, settings)}
      connected={connected}
      layout={layout}
    />
  );
}

let tabId = "";
const show = async ({ layout = "desktop", engine = "postgres", settings = {}, connected = true }: {
  layout?: "desktop" | "mobile"; engine?: DatabaseEngine; settings?: Partial<DatabaseSettings>; connected?: boolean;
} = {}) => {
  useDatabaseStore.getState().ensure(SID, engine);
  useDatabaseStore.getState().openTool(SID, "monitor");
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
  render(<Tool layout={layout} settings={settings} connected={connected} />);
  await waitFor(() => expect(session(7)).toBeTruthy());
};

const session = (id: number) => document.querySelector<HTMLElement>(`[data-monitor-session="${id}"]`);
const shownIds = () => [...document.querySelectorAll("[data-monitor-session]")].map((r) => Number(r.getAttribute("data-monitor-session")));
const action = (id: number, mode: string) => session(id)!.querySelector<HTMLButtonElement>(`[data-monitor-action="${mode}"]`)!;
const dialog = () => screen.getByRole("dialog");
const button = (label: string) => screen.getAllByRole("button").find((b) => b.textContent?.startsWith(label))!;
const prefs = () => activeTab(useDatabaseStore.getState().sessions[SID]).tool?.monitor;
const confirmIn = (mode: string) => within(dialog()).getByRole("button", { name: `${M}.action.${mode}` });
const tapRow = (row: Element | null) => fireEvent.click(row!.querySelector("button")!);

afterEach(async () => {
  cleanup();
  await useDatabaseMonitorStore.getState().dispose(tabId);
});
beforeEach(() => {
  vi.clearAllMocks();
  db.dbServerActivity.mockReset();
  db.dbServerActivity.mockResolvedValue(activity());
  db.dbEndSession.mockReset();
  db.dbEndSession.mockResolvedValue(ended("done"));
  useDatabaseMonitorStore.setState({ monitors: {} });
  useDatabaseStore.setState({ sessions: {} });
  useSessionStore.setState({ sessions: [{ id: SID, connectionId: "c1", connectionName: "crm", status: "connected", type: "database" }], activeSessionId: SID });
});

describe("desktop", () => {
  test("lists sessions longest first with idle last, flags the long one, badges the app's own and says hidden queries", async () => {
    await show();
    expect(shownIds()).toEqual([7, 9, 10, 11, 8]);
    expect(session(7)!.querySelector("[data-monitor-long]")).toBeTruthy();
    expect(session(9)!.querySelector("[data-monitor-long]")).toBeNull();
    expect(session(9)!.querySelector('[data-monitor-state="waiting"]')).toBeTruthy();
    expect(session(10)!.querySelector('[data-monitor-own="monitor"]')).toBeTruthy();
    expect(session(11)!.querySelector('[data-monitor-own="workspace"]')).toBeTruthy();
    expect(within(session(8)!).getByText(`${M}.queryHidden`)).toBeTruthy();
    const line = session(7)!.querySelector<HTMLElement>("[data-monitor-query-line]")!;
    expect(line.textContent).toBe("UPDATE orders SET paid = true");
    expect(line.title).toBe("UPDATE orders\n  SET paid = true");
    expect(document.querySelector('[data-monitor-summary="active"]')!.textContent).toContain('"count":3');
    expect(document.querySelector('[data-monitor-summary="blocked"]')!.textContent).toContain('"count":1');
    expect(document.querySelector('[data-monitor-note="queryTextHidden"]')).toBeTruthy();
    expect(document.querySelector('[data-monitor-note="locksSummaryOnly"]')).toBeNull();
    expect(document.querySelector("[data-monitor-updated]")).toBeTruthy();
  });

  test("the monitor's own row has both actions greyed out with the reason, and they send nothing", async () => {
    await show();
    for (const mode of ["cancel", "terminate"]) {
      expect(action(10, mode).getAttribute("aria-disabled")).toBe("true");
      expect(action(10, mode).title).toBe(`${M}.reason.ownConnection`);
      fireEvent.click(action(10, mode));
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(action(7, "terminate").getAttribute("aria-disabled")).toBeNull();
  });

  test("a read-only host greys every action out with the read-only reason", async () => {
    await show({ settings: { read_only: true } });
    expect(action(7, "cancel").title).toBe("database.tools.reason.readOnly");
    expect(action(7, "terminate").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(action(7, "terminate"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(db.dbEndSession).not.toHaveBeenCalled();
  });

  test("on SQL Server only Cancel is greyed out, with the whole-session reason", async () => {
    await show({ engine: "mssql" });
    expect(action(7, "cancel").getAttribute("aria-disabled")).toBe("true");
    expect(action(7, "cancel").title).toBe(`${M}.reason.wholeSessionOnly`);
    expect(action(7, "terminate").getAttribute("aria-disabled")).toBeNull();
  });

  test("End asks first with the session, its query and what happens, then ends it by id and start", async () => {
    await show();
    fireEvent.click(action(7, "terminate"));
    const box = within(dialog());
    expect(dialog().querySelector('[data-monitor-confirm="terminate"]')).toBeTruthy();
    expect(dialog().querySelector("[data-monitor-confirm-session]")!.textContent).toContain("alice");
    expect(dialog().querySelector("[data-monitor-query]")!.textContent).toBe("UPDATE orders\n  SET paid = true");
    expect(box.getByText(`${M}.confirm.terminateMessage`)).toBeTruthy();
    expect(dialog().querySelector("[data-production]")).toBeNull();
    expect(db.dbEndSession).not.toHaveBeenCalled();
    fireEvent.click(confirmIn("terminate"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(db.dbEndSession).toHaveBeenCalledWith(SID, { id: 7, started: "2026-12-05T10:00:00Z", user: "alice", host: "10.0.0.4" }, "terminate");
    expect(appToast).toHaveBeenCalledWith("success", `${M}.outcome.terminate`);
  });

  test("Cancel says only the statement stops; a production host confirms in the production style", async () => {
    await show({ settings: { environment: "production" } });
    fireEvent.click(action(9, "cancel"));
    expect(within(dialog()).getByText(`${M}.confirm.cancelMessage`)).toBeTruthy();
    expect(dialog().querySelector("[data-production]")).toBeTruthy();
    fireEvent.click(confirmIn("cancel"));
    await waitFor(() => expect(db.dbEndSession).toHaveBeenCalledWith(SID, expect.objectContaining({ id: 9 }), "cancel"));
  });

  test("a session that already ended says so and the list refreshes", async () => {
    db.dbEndSession.mockResolvedValueOnce(ended("alreadyEnded"));
    await show();
    const loads = db.dbServerActivity.mock.calls.length;
    fireEvent.click(action(7, "terminate"));
    fireEvent.click(confirmIn("terminate"));
    await waitFor(() => expect(appToast).toHaveBeenCalledWith("info", `${M}.outcome.alreadyEnded`));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(db.dbServerActivity.mock.calls.length).toBe(loads + 1));
  });

  test("a failure stays in the dialog", async () => {
    db.dbEndSession.mockRejectedValueOnce(new Error("permission denied to terminate"));
    await show();
    fireEvent.click(action(7, "terminate"));
    fireEvent.click(confirmIn("terminate"));
    await waitFor(() => expect(within(dialog()).getByRole("alert").textContent).toBe("permission denied to terminate"));
    expect(appToast).not.toHaveBeenCalled();
  });

  test("ending this window's own connection names its database and what its tabs lose", async () => {
    await show();
    fireEvent.click(action(11, "terminate"));
    expect(dialog().querySelector("[data-monitor-confirm-workspace]")!.textContent).toBe(`${M}.confirm.workspace.terminate {"database":"crm"}`);
    expect(dialog().querySelector('[data-monitor-own="workspace"]')!.getAttribute("title")).toBe(`${M}.own.workspaceTip {"database":"crm"}`);
  });

  test("disconnected, every action is greyed out with the reason", async () => {
    await show({ connected: false });
    for (const mode of ["cancel", "terminate"]) {
      expect(action(7, mode).getAttribute("aria-disabled")).toBe("true");
      expect(action(7, mode).title).toBe("database.tools.reason.disconnected");
    }
    fireEvent.click(action(7, "terminate"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Cancel is greyed out with nothing running, and both on a server thread", async () => {
    db.dbServerActivity.mockResolvedValue({ ...activity(), sessions: [...activity().sessions, serverSession(12, { state: "background", user: "event_scheduler" })] });
    await show();
    expect(action(8, "cancel").title).toBe(`${M}.reason.notRunning`);
    expect(action(8, "terminate").getAttribute("aria-disabled")).toBeNull();
    for (const mode of ["cancel", "terminate"]) expect(action(12, mode).title).toBe(`${M}.reason.serverThread`);
  });

  test("Hide idle is greyed out in Locks, which it doesn't filter", async () => {
    await show();
    const hideIdle = () => screen.getByRole("switch", { name: `${M}.hideIdle` }) as HTMLButtonElement;
    expect(hideIdle().disabled).toBe(false);
    fireEvent.click(button(`${M}.view.locks`));
    expect(hideIdle().disabled).toBe(true);
    expect(document.querySelector("[data-monitor-hide-idle]")!.getAttribute("title")).toBe(`${M}.hideIdleSessionsOnly`);
  });

  test("Locks lists each lock with its notes, and a lock's session jumps to it in Sessions", async () => {
    await show();
    fireEvent.click(button(`${M}.view.locks`));
    expect(prefs()?.view).toBe("locks");
    expect(document.querySelector('[data-monitor-note="locksSummaryOnly"]')).toBeTruthy();
    expect(document.querySelector('[data-monitor-note="queryTextHidden"]')).toBeNull();
    expect(document.querySelector('[data-monitor-lock="9"] [data-monitor-lock-status="waiting"]')).toBeTruthy();
    expect(document.querySelector('[data-monitor-lock="7"] [data-monitor-lock-status="granted"]')).toBeTruthy();
    fireEvent.click(document.querySelector('[data-monitor-lock="7"] [data-monitor-jump="7"]')!);
    expect(prefs()?.view).toBe("sessions");
    expect(session(7)!.getAttribute("data-selected")).toBe("true");
  });

  test("jumping to a session the filter hides clears the filter", async () => {
    await show();
    act(() => useDatabaseMonitorStore.getState().setPrefs(SID, tabId, { view: "locks", filter: "orders" }));
    fireEvent.click(document.querySelector('[data-monitor-lock="9"] [data-monitor-jump="9"]')!);
    expect(prefs()).toMatchObject({ view: "sessions", filter: "", hideIdle: false });
    expect(session(9)!.getAttribute("data-selected")).toBe("true");
  });

  test("a blocked session's blocker is a link to it", async () => {
    await show();
    fireEvent.click(session(9)!.querySelector('[data-monitor-blocked-by] [data-monitor-jump="7"]')!);
    expect(session(7)!.getAttribute("data-selected")).toBe("true");
  });

  test("the filter matches the state as shown, and Hide idle drops idle rows", async () => {
    await show();
    fireEvent.change(screen.getByPlaceholderText(`${M}.filter`), { target: { value: "state.waiting" } });
    expect(shownIds()).toEqual([9]);
    fireEvent.change(screen.getByPlaceholderText(`${M}.filter`), { target: { value: "" } });
    fireEvent.click(screen.getByRole("switch", { name: `${M}.hideIdle` }));
    expect(shownIds()).toEqual([7, 9, 10, 11]);
  });

  test("Refresh and F5 load again; disconnected, Refresh is greyed with the reason", async () => {
    await show();
    const loads = db.dbServerActivity.mock.calls.length;
    fireEvent.click(document.querySelector("[data-monitor-refresh]")!);
    await waitFor(() => expect(db.dbServerActivity.mock.calls.length).toBe(loads + 1));
    fireEvent.keyDown(document.querySelector("[data-db-monitor]")!, { key: "F5" });
    await waitFor(() => expect(db.dbServerActivity.mock.calls.length).toBe(loads + 2));
    cleanup();
    render(<Tool layout="desktop" settings={{}} connected={false} />);
    const refresh = document.querySelector<HTMLButtonElement>("[data-monitor-refresh]")!;
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    expect(refresh.title).toBe("database.tools.reason.disconnected");
  });

  test("a first load that fails offers Try again", async () => {
    db.dbServerActivity.mockReset();
    db.dbServerActivity.mockRejectedValueOnce(new Error("connection refused"));
    db.dbServerActivity.mockResolvedValue(activity());
    useDatabaseStore.getState().ensure(SID, "postgres");
    useDatabaseStore.getState().openTool(SID, "monitor");
    tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
    render(<Tool layout="desktop" settings={{}} connected />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("connection refused"));
    fireEvent.click(screen.getByRole("button", { name: "database.tools.tryAgain" }));
    await waitFor(() => expect(session(7)).toBeTruthy());
  });
});

describe("mobile", () => {
  test("sessions are rows; a tap opens a sheet with every field, the full query and both actions", async () => {
    await show({ layout: "mobile" });
    expect(shownIds()).toEqual([7, 9, 10, 11, 8]);
    expect(session(7)!.textContent).toContain("alice · crm");
    tapRow(session(7));
    const sheet = document.querySelector<HTMLElement>('[data-monitor-sheet="7"]')!;
    expect(sheet.querySelector("[data-monitor-query]")!.textContent).toBe("UPDATE orders\n  SET paid = true");
    expect(within(sheet).getByText(`${M}.column.client`)).toBeTruthy();
    expect(within(sheet).getByText("10.0.0.4")).toBeTruthy();
    fireEvent.click(sheet.querySelector('[data-monitor-sheet-action="cancel"]')!);
    expect(document.querySelector("[data-monitor-sheet]")).toBeNull();
    fireEvent.click(confirmIn("cancel"));
    await waitFor(() => expect(db.dbEndSession).toHaveBeenCalledWith(SID, expect.objectContaining({ id: 7 }), "cancel"));
  });

  test("a sheet whose session ends meanwhile stays open, says so and greys both actions out", async () => {
    await show({ layout: "mobile" });
    tapRow(session(7));
    db.dbServerActivity.mockResolvedValue({ ...activity(), sessions: activity().sessions.filter((r) => r.id !== 7) });
    await act(() => useDatabaseMonitorStore.getState().refresh(tabId));
    expect(session(7)).toBeNull();
    const sheet = document.querySelector<HTMLElement>('[data-monitor-sheet="7"]')!;
    expect(sheet.getAttribute("data-monitor-sheet-ended")).toBe("true");
    expect(sheet.querySelector("[data-monitor-query]")!.textContent).toBe("UPDATE orders\n  SET paid = true");
    for (const mode of ["cancel", "terminate"]) {
      const row = sheet.querySelector<HTMLButtonElement>(`[data-monitor-sheet-action="${mode}"]`)!;
      expect(row.disabled).toBe(true);
      expect(row.textContent).toContain(`${M}.outcome.alreadyEnded`);
    }
  });

  test("the options sheet greys Hide idle out in Locks and says why", async () => {
    await show({ layout: "mobile" });
    fireEvent.click(document.querySelector('[data-monitor-view="locks"]')!);
    fireEvent.click(document.querySelector("[data-monitor-options]")!);
    const options = document.querySelector<HTMLElement>("[data-monitor-options-sheet]")!;
    expect((within(options).getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    expect(options.querySelector("[data-monitor-hide-idle]")!.textContent).toContain(`${M}.hideIdleSessionsOnly`);
  });

  test("the monitor's own row sheet greys both actions out and says why", async () => {
    await show({ layout: "mobile" });
    tapRow(session(10));
    const sheet = document.querySelector<HTMLElement>('[data-monitor-sheet="10"]')!;
    for (const mode of ["cancel", "terminate"]) {
      const row = sheet.querySelector<HTMLButtonElement>(`[data-monitor-sheet-action="${mode}"]`)!;
      expect(row.disabled).toBe(true);
      expect(row.textContent).toContain(`${M}.reason.ownConnection`);
    }
  });

  test("a lock row opens its session's sheet", async () => {
    await show({ layout: "mobile" });
    fireEvent.click(document.querySelector('[data-monitor-view="locks"]')!);
    const lock = document.querySelector('[data-monitor-lock^="9:"]');
    expect(lock!.textContent).toContain("public.orders");
    tapRow(lock);
    expect(document.querySelector('[data-monitor-sheet="9"]')).toBeTruthy();
  });

  test("the options sheet picks the interval and Hide idle", async () => {
    await show({ layout: "mobile" });
    fireEvent.click(document.querySelector("[data-monitor-options]")!);
    fireEvent.click(document.querySelector('[data-monitor-interval="0"]')!);
    expect(prefs()?.interval).toBe(0);
    fireEvent.click(within(document.querySelector<HTMLElement>("[data-monitor-options-sheet]")!).getByRole("switch"));
    expect(prefs()?.hideIdle).toBe(true);
    expect(session(8)).toBeNull();
  });
});

test("the monitor's heading names the server, not the host's default database", () => {
  useDatabaseStore.getState().ensure(SID, "postgres");
  useDatabaseStore.setState((s) => ({ sessions: { ...s.sessions, [SID]: { ...s.sessions[SID], databases: { names: ["app"], default: "app", complete: true } } } }));
  useDatabaseStore.getState().openTool(SID, "monitor");
  const current = useDatabaseStore.getState().sessions[SID];
  expect(toolTabHeading(t as never, current, activeTab(current), host("postgres"))?.detail).toBe("crm · PostgreSQL");
  useDatabaseStore.getState().openTool(SID, "dump");
  const next = useDatabaseStore.getState().sessions[SID];
  expect(toolTabHeading(t as never, next, activeTab(next), host("postgres"))?.detail).toBe("app");
});
