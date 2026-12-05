// @vitest-environment jsdom
import { test, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import type { DbSchemaTree } from "@/services/database";

const h = vi.hoisted(() => ({
  openTable: vi.fn(async () => {}),
  names: [] as { database: string | null; settle: (outcome: DbSchemaTree | Error) => void }[],
}));

vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => [] }));
vi.mock("@/hooks/useLocalShells", () => ({ useLocalShells: () => [] }));
vi.mock("@/hooks/useInstallablePlugins", () => ({
  useInstallablePlugins: () => ({ merged: [], taken: new Set(), appVersion: "1.0.0" }),
}));
vi.mock("@/services/launch", () => ({ launchHost: vi.fn(), launchQuickConnect: vi.fn(), launchLocalShell: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined), isTauri: () => false }));
vi.mock("@/services/database", async (orig) => ({
  ...(await orig<typeof import("@/services/database")>()),
  dbObjectNames: vi.fn((_id: string, database: string | null) => new Promise<DbSchemaTree>((resolve, reject) => {
    h.names.push({ database, settle: (outcome) => (outcome instanceof Error ? reject(outcome) : resolve(outcome)) });
  })),
}));

import { useUIStore } from "@/stores/uiStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useDatabaseStore } from "@/stores/databaseStore";
import { useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { tableObjectKey } from "@/lib/database/schemaObjects";
import { dbSession, loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import type { TerminalSession } from "@/types";
import OmniSearch from "./OmniSearch";

const ID = "d1";
const shop = loadedSchemas([schemaNode({ tables: [tableNode("customers"), tableNode("orders")] })]);
const key = (table: string) => tableObjectKey({ schema: "public", table }, "table", null);
const archive: DbSchemaTree = { schemas: [schemaNode({ tables: [tableNode("orders_archive")] })] };

const active = (type: TerminalSession["type"], status: TerminalSession["status"] = "connected") =>
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "shop", status, type }], activeSessionId: ID });

const open = (seed: string) => {
  useUIStore.setState({ omniSeed: seed });
  const onClose = vi.fn();
  return { onClose, ...render(<OmniSearch onClose={onClose} />) };
};

const row = (text: string | RegExp) => screen.getAllByRole("option").find((o) => within(o).queryByText(text))!;

beforeEach(() => {
  vi.clearAllMocks();
  h.names.length = 0;
  Element.prototype.scrollIntoView = vi.fn();
  active("database");
  useDatabaseStore.setState({ sessions: { [ID]: dbSession({ schemas: shop }) }, openTable: h.openTable });
  useDatabaseWorkbenchStore.setState({ objects: {} });
});
afterEach(cleanup);

test("lists the matching objects first, under Database, and Enter opens a table on its database and closes", () => {
  const { onClose } = open("ord");
  expect(screen.getByText("Database")).toBeTruthy();
  expect(screen.getAllByRole("option")[0].textContent).toContain("orders");
  fireEvent.keyDown(window, { key: "Enter" });
  expect(h.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "orders" }, "data", null, "table");
  expect(onClose).toHaveBeenCalled();
});

test("an empty query lists the host's pinned objects, then its recent ones", () => {
  useDatabaseWorkbenchStore.setState({ objects: { c1: { pinned: [key("customers")], recent: [key("orders")] } } });
  open("");
  const [first, second] = screen.getAllByRole("option");
  expect(first.textContent).toContain("customers");
  expect(within(first).getByTitle("Pinned")).toBeTruthy();
  expect(second.textContent).toContain("orders");
  expect(within(second).getByTitle("Recent")).toBeTruthy();
});

test("searching more databases stays open, shows its progress, and lists what each one finds", async () => {
  const { onClose } = open("ord");
  fireEvent.click(screen.getByText("Search 2 more databases"));
  expect(onClose).not.toHaveBeenCalled();
  expect(h.names.map((n) => n.database)).toEqual(["billing"]);
  expect(screen.getByText("Searching 1 of 2…")).toBeTruthy();
  await act(async () => h.names[0].settle(new Error("denied")));
  expect(screen.getByText("Searching 2 of 2…")).toBeTruthy();
  await act(async () => h.names[1].settle(archive));
  expect(screen.getByText("orders_archive")).toBeTruthy();
  expect(screen.getByText("Search 1 more database")).toBeTruthy();
  expect(screen.getByText("1 couldn't be searched")).toBeTruthy();
});

test("the search row stays selected while the results it finds land above it", async () => {
  open("ord");
  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(row("Search 2 more databases").getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(window, { key: "Enter" });
  await act(async () => h.names[0].settle(archive));
  const searching = row("Searching 2 of 2…");
  expect(screen.getAllByRole("option").indexOf(searching)).toBe(2);
  expect(searching.getAttribute("aria-selected")).toBe("true");
});

test("reopened mid-search, the palette shows the search under way and offers no second one", () => {
  const first = open("ord");
  fireEvent.click(screen.getByText("Search 2 more databases"));
  first.unmount();
  open("ord");
  expect(screen.getByText("Searching 1 of 2…")).toBeTruthy();
  expect(screen.queryByText(/more database/)).toBeNull();
  expect(h.names).toHaveLength(1);
});

test("closing the palette mid-search keeps the search going into the store", async () => {
  const { unmount } = open("ord");
  fireEvent.click(screen.getByText("Search 2 more databases"));
  unmount();
  await act(async () => h.names[0].settle(archive));
  await act(async () => h.names[1].settle(archive));
  const names = useDatabaseStore.getState().sessions[ID].objectNames;
  expect([names.billing?.tree, names.crm?.tree]).toEqual([archive, archive]);
});

test("disconnected, objects are still listed but opening one says why, and searching more is greyed out", () => {
  active("database", "disconnected");
  const { onClose } = open("ord");
  fireEvent.keyDown(window, { key: "Enter" });
  expect(within(row("orders")).getByText("Disconnected")).toBeTruthy();
  expect(h.openTable).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  const more = row("Search 2 more databases");
  expect(more.getAttribute("aria-disabled")).toBe("true");
  expect(within(more).getByText("Disconnected")).toBeTruthy();
});

test("without an active database session there is no Database section and nothing is queried", () => {
  active("ssh");
  open("ord");
  expect(screen.queryByText("Database")).toBeNull();
  expect(screen.queryByText("orders")).toBeNull();
  expect(screen.queryByText(/more database/)).toBeNull();
  expect(h.names).toHaveLength(0);
  expect(h.openTable).not.toHaveBeenCalled();
});
