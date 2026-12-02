import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ProcessInfo } from "@/lib/database/types";

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key) }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/database/metadata", () => ({
  listProcesses: vi.fn(),
  listLocks: vi.fn(),
  killProcessStatement: vi.fn(),
}));
vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: () => ({ readOnly: true, dangerous: [], kinds: ["SELECT"] }),
}));
vi.mock("@/lib/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/database/client")>()),
  query: vi.fn(async () => []),
}));

import { query } from "@/lib/database/client";
import { killProcessStatement, listLocks, listProcesses } from "@/lib/database/metadata";
import { findSession, useDatabaseWorkbench, type ToolTab } from "@/stores/databaseWorkbenchStore";
import { ServerMonitor } from "./ServerMonitor";

const process = (over: Partial<ProcessInfo>): ProcessInfo => ({
  id: "1", user: "app", database: "shop", client: "10.0.0.5", state: "active", durationSeconds: 3,
  query: "SELECT 1", waiting: "", isCurrentSession: false, ...over,
});

const tab: ToolTab = { id: "tool-1", kind: "tool", tool: "server-monitor", title: "Monitor" };

function openSession(engine: "postgresql" | "sqlite" = "postgresql") {
  useDatabaseWorkbench.getState().addSession(
    { id: "s-" + engine, name: "shop", engine, writable: true, database: "shop", serverVersion: "PostgreSQL 16.4" },
    { environment: "" },
  );
  return findSession("s-" + engine)!;
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.mocked(listProcesses).mockResolvedValue([
    process({ id: "41", user: "monitor", isCurrentSession: true, query: "SELECT * FROM pg_stat_activity" }),
    process({ id: "42", user: "batch", query: "UPDATE orders SET paid = true", durationSeconds: 95 }),
    process({ id: "43", user: "reporting", state: "idle", query: "" }),
  ]);
  vi.mocked(listLocks).mockResolvedValue([{ processId: "42", objectName: "orders", mode: "RowExclusiveLock", granted: false }]);
  vi.mocked(killProcessStatement).mockReturnValue({ sql: "SELECT pg_terminate_backend(?)", parameters: ["42"] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
});

describe("ServerMonitor", () => {
  it("lists sessions and highlights the monitor's own connection", async () => {
    render(<ServerMonitor session={openSession()} tab={tab} active />);
    const grid = await screen.findByRole("grid", { name: "database.tools.monitor.processesLabel" });
    await waitFor(() => expect(within(grid).getAllByRole("row")).toHaveLength(4));
    const own = within(grid).getByText("41").closest("tr")!;
    expect(within(own).getByText("database.tools.monitor.thisSession")).toBeTruthy();
    expect(within(own).getAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByText('database.tools.monitor.blocked {"n":1}')).toBeTruthy();
  });

  it("filters sessions", async () => {
    render(<ServerMonitor session={openSession()} tab={tab} active />);
    const grid = await screen.findByRole("grid", { name: "database.tools.monitor.processesLabel" });
    await waitFor(() => expect(within(grid).getAllByRole("row")).toHaveLength(4));
    fireEvent.change(screen.getByLabelText("database.tools.monitor.filter"), { target: { value: "orders" } });
    expect(within(grid).getAllByRole("row")).toHaveLength(2);
    expect(within(grid).getByText("42")).toBeTruthy();
  });

  it("terminates a session only after confirmation, through the queue", async () => {
    render(<ServerMonitor session={openSession()} tab={tab} active />);
    const grid = await screen.findByRole("grid", { name: "database.tools.monitor.processesLabel" });
    await waitFor(() => expect(within(grid).getByText("42")).toBeTruthy());
    const row = within(grid).getByText("42").closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "database.tools.monitor.terminate" }));
    expect(query).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("UPDATE orders SET paid = true")).toBeTruthy();
    fireEvent.click(within(dialog).getByText("database.tools.monitor.terminate"));
    await waitFor(() => expect(query).toHaveBeenCalledWith("s-postgresql", { sql: "SELECT pg_terminate_backend(?)", parameters: ["42"] }));
    expect(killProcessStatement).toHaveBeenCalledWith("postgresql", "42", "terminate");
  });

  it("shows the lock list and jumps back to the waiting session", async () => {
    render(<ServerMonitor session={openSession()} tab={tab} active />);
    await screen.findByText("42");
    fireEvent.click(screen.getByText('database.tools.monitor.locks {"n":1}'));
    const locks = screen.getByRole("grid", { name: "database.tools.monitor.locksLabel" });
    expect(within(locks).getByText("orders")).toBeTruthy();
    fireEvent.click(within(locks).getByRole("button", { name: "42" }));
    expect(screen.getByRole("grid", { name: "database.tools.monitor.processesLabel" })).toBeTruthy();
  });

  it("explains that SQLite has no server monitor", () => {
    render(<ServerMonitor session={openSession("sqlite")} tab={tab} active />);
    expect(screen.getByText("database.tools.monitor.notAvailableTitle")).toBeTruthy();
    expect(listProcesses).not.toHaveBeenCalled();
  });

  it("does not poll while the tab is hidden", () => {
    render(<ServerMonitor session={openSession()} tab={tab} active={false} />);
    expect(listProcesses).not.toHaveBeenCalled();
  });
});
