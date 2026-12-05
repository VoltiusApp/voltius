// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: string }) => (o?.n ? `${k}:${o.n}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({
  default: ({ title, children }: { title?: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));
const writeClipboard = vi.hoisted(() => vi.fn());
vi.mock("@/utils/clipboard", () => ({ writeClipboard }));
vi.mock("../shared/SqlEditor", () => ({ SqlEditor: () => null, SqlPreview: () => null, runEditorSelection: () => {} }));

import type { Connection } from "@/types";
import { activeTab, useDatabaseStore } from "@/stores/databaseStore";
import { schemaNode } from "@/lib/database/schemaTestFixtures";
import { ID, seedSchemas } from "../shared/filterTestFixtures";
import { QueryView, TablesView } from "./MobileDatabaseScreen";

const schema = schemaNode({
  tables: [{ name: "orders", kind: "table", columns: [] }],
  routines: [{ name: "f", kind: "function", arguments: "a integer", returns: "integer" }],
  triggers: [{ name: "orders_trg", table: "orders", timing: "AFTER INSERT" }],
  sequences: [{ name: "orders_id_seq", type_name: "bigint" }],
});
const actions = { openDefinition: vi.fn(), openTable: vi.fn(), loadSchema: vi.fn() };
const onOpened = vi.fn();

const show = (connected = true) => {
  const session = useDatabaseStore.getState().sessions[ID];
  render(<TablesView sessionId={ID} session={session} connected={connected} onOpened={onOpened} />);
};
const tap = (id: string) => fireEvent.click(document.querySelector(`[data-mobile-db-object-actions="${id}"]`) as HTMLElement);
const choice = (slug: string) => document.querySelector(`[data-mobile-db-object-action="${slug}"]`) as HTMLButtonElement | null;

afterEach(cleanup);

beforeEach(() => {
  for (const fn of [...Object.values(actions), onOpened, writeClipboard]) fn.mockReset();
  useDatabaseStore.setState({ sessions: {}, ...actions });
  useDatabaseStore.getState().ensure(ID, "postgres");
  seedSchemas([schema]);
});

test("lists routines, triggers and sequences in their own sections with details", () => {
  show();
  for (const label of ["tables", "routines", "triggers", "sequences"]) {
    expect(screen.getByText(`database.workspace.explorer.${label}`)).toBeTruthy();
  }
  expect(document.querySelector('[data-mobile-db-object="function:public.f(a integer)"]')?.textContent).toContain("integer");
  expect(document.querySelector('[data-mobile-db-object="trigger:public.orders_trg@orders"]')?.textContent).toContain("AFTER INSERT · orders");
  expect(document.querySelector('[data-mobile-db-table="public.orders"]')).toBeTruthy();
});

test("a trigger's sheet offers definition, copy and open table; definition opens the query view", () => {
  show();
  tap("trigger:public.orders_trg@orders");
  expect(choice("definition")).toBeTruthy();
  expect(choice("copy")).toBeTruthy();
  expect(choice("open")).toBeTruthy();
  fireEvent.click(choice("definition")!);
  expect(actions.openDefinition).toHaveBeenCalledWith(ID, null, expect.objectContaining({ name: "orders_trg", kind: "trigger", table: "orders" }));
  expect(onOpened).toHaveBeenCalledWith("query");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("copy name writes the object name; routines have no open table", () => {
  show();
  tap("function:public.f(a integer)");
  expect(choice("open")).toBeNull();
  fireEvent.click(choice("copy")!);
  expect(writeClipboard).toHaveBeenCalledWith("f");
});

test("offline, show definition is greyed with the disconnected reason", () => {
  show(false);
  tap("sequence:public.orders_id_seq");
  const def = choice("definition")!;
  expect(def.textContent).toContain("database.workspace.status.disconnected");
  fireEvent.click(def);
  expect(actions.openDefinition).not.toHaveBeenCalled();
  expect(onOpened).not.toHaveBeenCalled();
});

test("a table's sheet opens it on the results view", () => {
  show();
  fireEvent.click(document.querySelector('[data-mobile-db-table-actions="public.orders"]') as HTMLElement);
  fireEvent.click(document.querySelector('[data-mobile-db-table-action="open"]') as HTMLElement);
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "orders" }, "data", null);
  expect(onOpened).toHaveBeenCalledWith("results");
});

test("a definition that failed to load shows its error on the query view", () => {
  useDatabaseStore.setState((s) => {
    const cur = s.sessions[ID];
    return { sessions: { ...s.sessions, [ID]: { ...cur, tabs: cur.tabs.map((t) => ({ ...t, name: "f()", runError: new Error("no such function") })) } } };
  });
  const session = useDatabaseStore.getState().sessions[ID];
  render(<QueryView sessionId={ID} session={session} connection={{} as Connection} viewRef={{ current: null }} connected onShowTable={() => {}} />);
  screen.getByText("no such function");
  fireEvent.click(screen.getByRole("button", { name: "shared.errorBanner.dismiss" }));
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).runError).toBeNull();
});
