// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { commands } from "./database.commands";
import { commandGuard } from "@/commands/defineCommand";
import { useSessionStore } from "@/stores/sessionStore";
import { useConnectionStore } from "@/stores/connectionStore";
import { useDatabaseStore } from "@/stores/databaseStore";
import type { Connection, TerminalSession } from "@/types";

const cmd = commands.find((c) => c.id === "database.tool.import")!;
const label = () => { const l = cmd.label; return typeof l === "function" ? l() : l; };
const guard = () => commandGuard(cmd)?.();
const session = (type: TerminalSession["type"]): TerminalSession =>
  ({ id: "s1", connectionId: "c1", connectionName: "crm", status: "connected", type });
const host = (readOnly: boolean) =>
  ({ id: "c1", name: "crm", host: "db", port: 5432, connection_type: "database", database: { engine: "postgres", read_only: readOnly } }) as unknown as Connection;

describe("database tool commands", () => {
  beforeEach(() => {
    useDatabaseStore.setState({ sessions: {} });
    useConnectionStore.setState({ connections: [host(false)], teamConnections: {} });
  });

  test("one command per tool, named after it", () => {
    expect(label()).toBe("Database: Import CSV…");
    expect(commands.map((c) => c.id)).toEqual([
      "database.tool.import", "database.tool.dump", "database.tool.restore", "database.tool.schema-diff", "database.tool.data-diff",
      "database.tool.copy-table", "database.tool.new-table", "database.tool.users", "database.tool.er-diagram", "database.tool.monitor",
    ]);
  });

  test("the comparisons and the copy only read the active host, so a read-only host keeps them", () => {
    useConnectionStore.setState({ connections: [host(true)], teamConnections: {} });
    useSessionStore.setState({ sessions: [session("database")], activeSessionId: "s1" });
    for (const id of ["database.tool.schema-diff", "database.tool.data-diff", "database.tool.copy-table"]) {
      expect(commandGuard(commands.find((c) => c.id === id)!)?.()).toBeUndefined();
    }
  });

  test("with a terminal active the guard says a database tab is needed and does not proceed", () => {
    useSessionStore.setState({ sessions: [session("ssh")], activeSessionId: "s1" });
    expect(guard()).toEqual({ message: "Open a database tab first", proceed: false });
  });

  test("on a read-only host the guard gives the tool's own reason", () => {
    useConnectionStore.setState({ connections: [host(true)], teamConnections: {} });
    useSessionStore.setState({ sessions: [session("database")], activeSessionId: "s1" });
    expect(guard()).toEqual({ message: "Unavailable: this connection is read-only", proceed: false });
  });

  test("Ctrl+K finds Copy table by what it does", () => {
    const copy = commands.find((c) => c.id === "database.tool.copy-table")!;
    expect(typeof copy.label === "function" ? copy.label() : copy.label).toBe("Database: Copy table…");
    expect(copy.keywords).toEqual(expect.arrayContaining(["copy", "table", "migrate"]));
  });

  test("Ctrl+K finds the server monitor by what it shows, on a read-only host too, but never on SQLite", () => {
    const monitor = commands.find((c) => c.id === "database.tool.monitor")!;
    expect(typeof monitor.label === "function" ? monitor.label() : monitor.label).toBe("Database: Server monitor…");
    expect(monitor.keywords).toEqual(expect.arrayContaining(["sessions", "processlist", "locks", "kill"]));
    useConnectionStore.setState({ connections: [host(true)], teamConnections: {} });
    useSessionStore.setState({ sessions: [session("database")], activeSessionId: "s1" });
    expect(commandGuard(monitor)?.()).toBeUndefined();
    const sqlite = { ...host(false), database: { engine: "sqlite", read_only: false } } as unknown as Connection;
    useConnectionStore.setState({ connections: [sqlite], teamConnections: {} });
    expect(commandGuard(monitor)?.()).toEqual({ message: "Not available for this database engine", proceed: false });
  });

  test("opens the tool on the active database session", async () => {
    useSessionStore.setState({ sessions: [session("database")], activeSessionId: "s1" });
    useDatabaseStore.getState().ensure("s1", "postgres");
    const openTool = vi.spyOn(useDatabaseStore.getState(), "openTool");
    expect(guard()).toBeUndefined();
    await cmd.execute();
    expect(openTool).toHaveBeenCalledWith("s1", "import");
    openTool.mockRestore();
  });
});
