import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUIStore } from "@/stores/uiStore";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import {
  openDatabaseSession,
  registerDatabaseSessionCloser,
  requestDatabaseSessionClose,
} from "./databaseNav";

function addSession(id: string) {
  useDatabaseWorkbench.getState().addSession(
    { id, name: id, engine: "postgresql", writable: true, database: "app", serverVersion: "17" },
    {},
  );
}

beforeEach(() => {
  useUIStore.setState({ activeNav: "terminal", sftpPanelOpen: true, homeView: true });
  addSession("db-1");
  addSession("db-2");
});

afterEach(() => {
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
});

describe("openDatabaseSession", () => {
  it("shows the database page with the requested session selected", () => {
    openDatabaseSession("db-1");
    const ui = useUIStore.getState();
    expect(ui.activeNav).toBe("databases");
    expect(ui.sftpPanelOpen).toBe(false);
    expect(ui.homeView).toBe(false);
    expect(useDatabaseWorkbench.getState().activeSessionId).toBe("db-1");
  });
});

describe("database session close requests", () => {
  it("go to the handler the database page registered", () => {
    const close = vi.fn();
    const unregister = registerDatabaseSessionCloser(close);
    requestDatabaseSessionClose("db-2");
    expect(close).toHaveBeenCalledWith("db-2");
    unregister();
  });

  it("are dropped once the page unregistered", () => {
    const close = vi.fn();
    registerDatabaseSessionCloser(close)();
    requestDatabaseSessionClose("db-2");
    expect(close).not.toHaveBeenCalled();
  });

  it("an old page unregistering does not remove the newer page's handler", () => {
    const first = vi.fn();
    const second = vi.fn();
    const unregisterFirst = registerDatabaseSessionCloser(first);
    const unregisterSecond = registerDatabaseSessionCloser(second);
    unregisterFirst();
    requestDatabaseSessionClose("db-1");
    expect(second).toHaveBeenCalledWith("db-1");
    expect(first).not.toHaveBeenCalled();
    unregisterSecond();
  });
});
