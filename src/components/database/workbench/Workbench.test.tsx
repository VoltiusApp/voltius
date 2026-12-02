// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import "@/i18n";
import { useDatabaseWorkbench, type WorkbenchTab } from "@/stores/databaseWorkbenchStore";
import { SessionHostProvider, type SessionHost } from "./sessionHost";
import { Workbench } from "./Workbench";

const h = vi.hoisted(() => ({ transaction: vi.fn(async () => undefined), mounts: [] as string[] }));

vi.mock("@/lib/database/client", () => ({
  transaction: h.transaction, query: vi.fn(), disconnect: vi.fn(), cancel: vi.fn(),
}));
vi.mock("./explorer/Explorer", () => ({ Explorer: () => <div>explorer</div> }));
vi.mock("./query/QueryTabView", () => ({
  QueryTabView: ({ tab }: { tab: WorkbenchTab }) => {
    useEffect(() => {
      h.mounts.push(tab.id);
    }, [tab.id]);
    return <div>editor {tab.title}</div>;
  },
}));
vi.mock("./table/TableTabView", () => ({ TableTabView: () => <div>table view</div> }));
vi.mock("./tools/ToolTabView", () => ({ ToolTabView: () => <div>tool view</div> }));

const host: SessionHost = { attach: vi.fn(), close: vi.fn(async () => undefined) };

beforeEach(() => {
  h.mounts.length = 0;
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "", paletteOpen: false });
  useDatabaseWorkbench.getState().addSession(
    { id: "s1", name: "shop", engine: "postgresql", writable: false, database: "shop", serverVersion: "PostgreSQL 16.4" },
    { environment: "production" },
  );
});
afterEach(cleanup);

const store = () => useDatabaseWorkbench.getState().sessions[0];

function Harness() {
  const session = useDatabaseWorkbench((s) => s.sessions[0]);
  return (
    <SessionHostProvider value={host}>
      <Workbench session={session} active />
    </SessionHostProvider>
  );
}

test("production sessions show the warning stripe and the status bar facts", async () => {
  render(<Harness />);
  expect(screen.getByRole("note").textContent).toContain("Production database");
  const status = screen.getByRole("contentinfo", { name: "Connection status" });
  expect(status.textContent).toContain("Production");
  expect(status.textContent).toContain("PostgreSQL 16.4");
  expect(status.textContent).toContain("Read-only");
  expect(await screen.findByText("editor Query 1")).toBeTruthy();
});

test("an open transaction shows its counter and commits from the status bar", async () => {
  render(<Harness />);
  act(() => useDatabaseWorkbench.getState().setTransaction("s1", { mode: "manual", open: true, statements: 3 }));
  expect(screen.getByText("Transaction · 3 statements")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Commit" }));
  await waitFor(() => expect(store().transaction).toMatchObject({ open: false, statements: 0 }));
  expect(h.transaction).toHaveBeenCalledWith("s1", "commit");
});

test("the auto-commit switch flips the transaction mode", () => {
  render(<Harness />);
  const toggle = screen.getByRole("switch", { name: /Auto-commit/ });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(store().transaction.mode).toBe("manual");
  expect(screen.getByRole("button", { name: "Begin transaction" })).toBeTruthy();
});

test("visited tab views stay mounted while switching tabs", async () => {
  render(<Harness />);
  await screen.findByText("editor Query 1");
  act(() => {
    useDatabaseWorkbench.getState().openTab("s1", { kind: "query", title: "Query 2", sql: "", dirty: false });
  });
  await screen.findByText("editor Query 2");
  act(() => useDatabaseWorkbench.getState().setActiveTab("s1", store().tabs[0].id));
  expect(screen.getByText("editor Query 2").closest("[role=tabpanel]")?.hasAttribute("hidden")).toBe(true);
  expect(h.mounts).toHaveLength(2);
});

test("the explorer can be hidden and shown again", () => {
  render(<Harness />);
  expect(screen.getByText("explorer")).toBeTruthy();
  act(() => useDatabaseWorkbench.getState().patchSession("s1", { explorer: { ...store().explorer, collapsed: true } }));
  expect(screen.queryByText("explorer")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show explorer" }));
  expect(screen.getByText("explorer")).toBeTruthy();
});
