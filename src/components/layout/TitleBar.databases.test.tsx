import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useDragStore } from "@/stores/dragStore";
import { useUIStore } from "@/stores/uiStore";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { registerDatabaseSessionCloser } from "@/services/databaseNav";
import TitleBar from "./TitleBar";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    startDragging: vi.fn(),
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/utils/icons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/icons")>()),
  getConnectionIcon: () => null,
  getConnectionIconColor: () => null,
}));

function addDatabase(id: string, name: string, database = name) {
  useDatabaseWorkbench.getState().addSession(
    { id, name, engine: "postgresql", writable: true, database, serverVersion: "17" },
    { environment: "production" },
  );
}

const databaseTab = (id: string) => document.querySelector<HTMLElement>(`[data-titlebar-key='database:${id}']`);
const vaultsButton = () => screen.getByRole("button", { name: /common.entity.vaults/ });

beforeEach(() => {
  useUIStore.setState({ activeNav: "terminal", sftpPanelOpen: false, homeView: false, hostPanelPinned: false });
  useDragStore.setState({ lastDragEndedAt: 0, isDragging: false });
  useSessionStore.setState({
    sessions: [{ id: "ssh-1", connectionId: "web", connectionName: "web", status: "connected", type: "ssh" }],
    activeSessionId: "ssh-1",
  } as never);
  useLayoutStore.setState({ splitTabs: [], activeSplitTabId: null, root: null, splitTabActive: false, titlebarOrder: [] });
  addDatabase("db-orders", "orders");
  addDatabase("db-crm", "crm", "crm_archive");
  useDatabaseWorkbench.getState().setActiveSession("db-orders");
});

afterEach(() => {
  cleanup();
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
});

describe("database sessions in the title bar", () => {
  it("shows one tab per open database session next to the server tabs", () => {
    render(<TitleBar />);
    expect(document.querySelector("[data-titlebar-key='session:ssh-1']")).not.toBeNull();
    expect(databaseTab("db-orders")?.textContent).toContain("orders");
    expect(databaseTab("db-crm")?.textContent).toContain("crm · crm_archive");
  });

  it("is not active while a terminal is shown", () => {
    render(<TitleBar />);
    expect(databaseTab("db-orders")?.dataset.stripActive).toBe("false");
  });

  it("opens the database page on the clicked session", () => {
    useUIStore.setState({ sftpPanelOpen: true });
    render(<TitleBar />);
    fireEvent.click(databaseTab("db-crm")!);
    expect(useUIStore.getState().activeNav).toBe("databases");
    expect(useUIStore.getState().sftpPanelOpen).toBe(false);
    expect(useDatabaseWorkbench.getState().activeSessionId).toBe("db-crm");
    expect(databaseTab("db-crm")?.dataset.stripActive).toBe("true");
    expect(databaseTab("db-orders")?.dataset.stripActive).toBe("false");
  });

  it("marks the active session instead of the vaults button on the database page", () => {
    useUIStore.setState({ activeNav: "databases" });
    render(<TitleBar />);
    expect(databaseTab("db-orders")?.dataset.stripActive).toBe("true");
    expect(vaultsButton().style.background).toBe("var(--t-vault-tab-bg)");
  });

  it("keeps the vaults button active while the connection library is shown", () => {
    useUIStore.setState({ activeNav: "databases" });
    useDatabaseWorkbench.getState().setActiveSession("");
    render(<TitleBar />);
    expect(databaseTab("db-orders")?.dataset.stripActive).toBe("false");
    expect(vaultsButton().style.background).toBe("var(--t-vault-tab-active-bg)");
  });

  it("asks the database page to close a session from its close button and with a middle click", () => {
    const close = vi.fn();
    const unregister = registerDatabaseSessionCloser(close);
    render(<TitleBar />);
    fireEvent.click(screen.getAllByLabelText("database.workbench.session.close")[0]);
    expect(close).toHaveBeenLastCalledWith("db-orders");
    fireEvent.pointerDown(databaseTab("db-crm")!, { button: 1 });
    expect(close).toHaveBeenLastCalledWith("db-crm");
    expect(useUIStore.getState().activeNav).toBe("terminal");
    unregister();
  });

  it("shows environment, read-only, activity and an open transaction on the tab", () => {
    useDatabaseWorkbench.getState().patchSession("db-crm", { status: "busy" });
    useDatabaseWorkbench.getState().setTransaction("db-crm", { open: true, statements: 2 });
    useDatabaseWorkbench.setState((s) => ({
      sessions: s.sessions.map((x) => (x.id === "db-crm" ? { ...x, writable: false } : x)),
    }));
    render(<TitleBar />);
    const tab = databaseTab("db-crm")!;
    expect(tab.querySelector('[data-environment="production"]')).not.toBeNull();
    expect(within(tab).getByRole("img", { name: "database.connections.card.readOnly" })).toBeTruthy();
    expect(within(tab).getByRole("img", { name: "database.workbench.session.status.busy" })).toBeTruthy();
    expect(within(tab).getByText("database.workbench.session.transactionBadge")).toBeTruthy();
  });

  it("the context menu disconnects the other database sessions", () => {
    const close = vi.fn();
    const unregister = registerDatabaseSessionCloser(close);
    render(<TitleBar />);
    fireEvent.contextMenu(databaseTab("db-orders")!);
    fireEvent.click(screen.getByText("database.workbench.session.closeOthers"));
    expect(close.mock.calls.map((c) => c[0])).toEqual(["db-crm"]);
    unregister();
  });

  it("shows nothing extra without database sessions", () => {
    useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
    render(<TitleBar />);
    expect(document.querySelector("[data-titlebar-key^='database:']")).toBeNull();
  });
});
