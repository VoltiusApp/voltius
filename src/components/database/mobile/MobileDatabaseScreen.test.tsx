// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
vi.mock("../shared/SqlEditor", () => ({ SqlEditor: () => null, SqlPreview: () => null, runEditorSelection: () => {}, formatBlock: () => null }));

import type { Connection } from "@/types";
import { activeTab, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { hostObjects, useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { tableObjectKey, type DbObjectKey } from "@/lib/database/schemaObjects";
import { loaded, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { ID, seedObjectNames, seedSchemas } from "../shared/filterTestFixtures";
import { QueryView, TablesView } from "./MobileDatabaseScreen";

const schema = schemaNode({
  tables: [tableNode("orders")],
  routines: [{ name: "f", kind: "function", arguments: "a integer", returns: "integer" }],
  triggers: [{ name: "orders_trg", table: "orders", timing: "AFTER INSERT" }],
  sequences: [{ name: "orders_id_seq", type_name: "bigint" }],
});
const actions = { openDefinition: vi.fn(), openTable: vi.fn(), loadSchema: vi.fn(), loadObjectNames: vi.fn() };
const onOpened = vi.fn();

const view = (connected = true) =>
  <TablesView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} browsing={undefined} onBrowse={() => {}} connected={connected} toolChoices={() => []} onOpened={onOpened} />;
const show = (connected = true) => render(view(connected));
const tap = (id: string) => fireEvent.click(document.querySelector(`[data-mobile-db-object-actions="${id}"]`) as HTMLElement);
const choice = (slug: string) => document.querySelector(`[data-mobile-db-object-action="${slug}"]`) as HTMLButtonElement | null;
const tableChoice = (slug: string) => document.querySelector(`[data-mobile-db-table-action="${slug}"]`) as HTMLButtonElement | null;
const openTableSheet = (id: string) => fireEvent.click(document.querySelector(`[data-mobile-db-table-actions="${id}"]`) as HTMLElement);
const saved = (id: string) => document.querySelector(`[data-mobile-db-saved="${id}"]`) as HTMLElement | null;
const savedIds = () => Array.from(document.querySelectorAll("[data-mobile-db-saved]")).map((r) => r.getAttribute("data-mobile-db-saved"));
const tapRow = (row: Element | null) => fireEvent.click(row?.querySelector("button") as HTMLElement);
const search = (text: string) =>
  fireEvent.change(document.querySelector("[data-mobile-db-object-search]") as HTMLInputElement, { target: { value: text } });
const searchMore = () => document.querySelector('[data-mobile-db-search-more="more"]');

const HOST = "c1";
const tableKey = (table: string) => tableObjectKey({ schema: "public", table }, "table", null);
const routineKey: DbObjectKey = { database: null, schema: "public", kind: "routine", name: "f", arguments: "a integer", table: null };
const saveObjects = (pinned: DbObjectKey[], recent: DbObjectKey[] = []) =>
  useDatabaseWorkbenchStore.setState({ objects: { [HOST]: { pinned, recent } } });
const pinnedKeys = () => hostObjects(useDatabaseWorkbenchStore.getState().objects, HOST).pinned;
const listed = (names: string[], over: Partial<DbSessionState> = {}) =>
  seedSchemas([schema], { hostId: HOST, databases: { default: "shop", names, complete: true }, ...over });
const rollupKey: DbObjectKey = { database: "analytics", schema: "public", kind: "routine", name: "rollup", arguments: null, table: null };
const rollupRef = { schema: "public", name: "rollup", kind: "procedure", arguments: null, table: null };
const analytics = loaded({
  schemas: [schemaNode({
    tables: [tableNode("orders_archive")],
    routines: [{ name: "rollup", kind: "procedure", arguments: null, returns: null }],
  })],
});

afterEach(cleanup);

beforeEach(() => {
  for (const fn of [...Object.values(actions), onOpened, writeClipboard]) fn.mockReset();
  useDatabaseStore.setState({ sessions: {}, ...actions });
  useDatabaseStore.getState().ensure(ID, "postgres");
  useDatabaseWorkbenchStore.setState({ objects: {} });
  seedSchemas([schema], { hostId: HOST });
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
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "orders" }, "data", null, "table");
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

test("pinned then recent objects sit above the schema sections with their schema, and a tap opens them", () => {
  saveObjects([tableKey("orders")], [routineKey]);
  show();
  expect(screen.getAllByRole("heading").slice(0, 3).map((h) => h.textContent)).toEqual([
    "database.workspace.explorer.pinned", "database.workspace.explorer.recent", "database.workspace.explorer.tables",
  ]);
  expect(saved("pinned:table:public.orders")?.textContent).toContain("public");
  tapRow(saved("pinned:table:public.orders"));
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "orders" }, "data", null, "table");
  expect(onOpened).toHaveBeenCalledWith("results");
  expect(saved("recent:function:public.f(a integer)")?.textContent).toContain("public · integer");
  tapRow(saved("recent:function:public.f(a integer)"));
  expect(actions.openDefinition).toHaveBeenCalledWith(ID, null, { schema: "public", name: "f", kind: "function", arguments: "a integer", table: null });
  expect(onOpened).toHaveBeenCalledWith("query");
});

test("a search lists the matching objects under Results, orders first, and a tap opens one", () => {
  saveObjects([tableKey("orders")]);
  show();
  search("ord");
  expect(screen.getByText("database.mobile.searchResults")).toBeTruthy();
  expect(screen.queryByText("database.workspace.explorer.pinned")).toBeNull();
  expect(screen.queryByText("database.workspace.explorer.tables")).toBeNull();
  expect(savedIds()[0]).toBe("results:table:public.orders");
  expect(savedIds()).toEqual(expect.arrayContaining(["results:trigger:public.orders_trg@orders", "results:sequence:public.orders_id_seq"]));
  expect(searchMore()).toBeNull();
  tapRow(saved("results:table:public.orders"));
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "orders" }, "data", null, "table");
  expect(onOpened).toHaveBeenCalledWith("results");
});

test("a search with no match says so", () => {
  show();
  search("zzz");
  expect(screen.getByText("database.mobile.noMatches")).toBeTruthy();
  expect(savedIds()).toEqual([]);
});

test("Search N more databases loads their object names only when tapped", () => {
  listed(["shop", "analytics"]);
  show();
  search("ord");
  expect(actions.loadObjectNames).not.toHaveBeenCalled();
  expect(searchMore()?.textContent).toContain("omni.database.searchMore");
  tapRow(searchMore());
  expect(actions.loadObjectNames).toHaveBeenCalledWith(ID, ["analytics"]);
});

test("mid-search the row shows its progress and the databases that failed, and starts no second search", () => {
  listed(["shop", "analytics", "crm"], {
    nameSearch: ["analytics", "crm"],
    objectNames: { analytics: { tree: null, loading: false, error: new Error("denied") }, crm: { tree: null, loading: true, error: null } },
  });
  show();
  search("ord");
  expect(searchMore()?.textContent).toContain("omni.database.searching");
  expect(searchMore()?.textContent).toContain("omni.database.failed");
  tapRow(searchMore());
  expect(actions.loadObjectNames).not.toHaveBeenCalled();
});

test("offline, Search N more databases is greyed out with the reason", () => {
  listed(["shop", "analytics"]);
  show(false);
  search("ord");
  expect(searchMore()?.textContent).toContain("database.workspace.status.disconnected");
  tapRow(searchMore());
  expect(actions.loadObjectNames).not.toHaveBeenCalled();
});

test("a table row shows its compact row estimate, and none when there is none", () => {
  seedSchemas([schemaNode({ tables: [tableNode("orders", { rows: 2_341_882 }), tableNode("users")] })], { hostId: HOST });
  show();
  expect(document.querySelector('[data-mobile-db-table="public.orders"]')?.textContent)
    .toContain("database.mobile.columns:0 · database.table.rows.estimate:2.3M");
  expect(document.querySelector('[data-mobile-db-table="public.users"]')?.textContent).not.toContain("database.table.rows.estimate");
});

test("a table's sheet offers Pin, then Unpin once pinned; an object's sheet offers Pin too", () => {
  show();
  openTableSheet("public.orders");
  expect(tableChoice("pin")?.textContent).toBe("database.workspace.explorer.pin");
  fireEvent.click(tableChoice("pin")!);
  expect(pinnedKeys()).toEqual([tableKey("orders")]);
  expect(saved("pinned:table:public.orders")).toBeTruthy();
  openTableSheet("public.orders");
  expect(tableChoice("pin")?.textContent).toBe("database.workspace.explorer.unpin");
  fireEvent.click(tableChoice("pin")!);
  expect(pinnedKeys()).toEqual([]);
  tap("sequence:public.orders_id_seq");
  expect(choice("pin")?.textContent).toBe("database.workspace.explorer.pin");
});

test("a pin whose object is gone stays listed, dimmed with Not found; Open is greyed with that reason and Unpin removes it", () => {
  saveObjects([tableKey("dropped")]);
  show();
  const gone = saved("pinned:table:public.dropped")!;
  expect(gone.textContent).toContain("public · database.workspace.explorer.notFound");
  expect(within(gone).getByText("dropped").className).toContain("italic");
  tapRow(gone);
  expect(actions.openTable).not.toHaveBeenCalled();
  expect(choice("open")?.disabled).toBe(true);
  expect(choice("open")?.textContent).toContain("database.workspace.explorer.notFound");
  expect(choice("pin")?.textContent).toBe("database.workspace.explorer.unpin");
  fireEvent.click(choice("pin")!);
  expect(pinnedKeys()).toEqual([]);
  expect(saved("pinned:table:public.dropped")).toBeNull();
});

test("tapping a pin in another database whose names aren't loaded loads them, then opens it", async () => {
  listed(["shop", "analytics"]);
  saveObjects([rollupKey]);
  actions.loadObjectNames.mockImplementation(async () => seedObjectNames("analytics", analytics));
  show();
  tapRow(saved("pinned:analytics:function:public.rollup"));
  expect(actions.loadObjectNames).toHaveBeenCalledWith(ID, ["analytics"]);
  await waitFor(() => expect(actions.openDefinition).toHaveBeenCalledWith(ID, "analytics", rollupRef));
  expect(onOpened).toHaveBeenCalledWith("query");
});

test("a pin whose database's names failed to load is dimmed with the reason, and a tap loads them again", async () => {
  listed(["shop", "analytics"], { objectNames: { analytics: { tree: null, loading: false, error: new Error("permission denied") } } });
  saveObjects([rollupKey]);
  actions.loadObjectNames.mockImplementation(async () => seedObjectNames("analytics", analytics));
  show();
  const failed = saved("pinned:analytics:function:public.rollup")!;
  expect(failed.textContent).toContain("analytics · public · permission denied");
  expect(within(failed).getByText("rollup").className).toContain("italic");
  tapRow(failed);
  expect(actions.loadObjectNames).toHaveBeenCalledWith(ID, ["analytics"]);
  await waitFor(() => expect(actions.openDefinition).toHaveBeenCalledWith(ID, "analytics", rollupRef));
});

test("offline, a routine pin's tap opens its sheet with Show definition greyed out with the reason", () => {
  saveObjects([routineKey]);
  show(false);
  tapRow(saved("pinned:function:public.f(a integer)"));
  expect(actions.openDefinition).not.toHaveBeenCalled();
  expect(choice("definition")?.disabled).toBe(true);
  expect(choice("definition")?.textContent).toContain("database.workspace.status.disconnected");
});

test("after searching more databases, a result in another database opens on that database", () => {
  listed(["shop", "analytics"]);
  actions.loadObjectNames.mockImplementation(async () => seedObjectNames("analytics", analytics));
  const { rerender } = show();
  search("orders_arch");
  tapRow(searchMore());
  expect(actions.loadObjectNames).toHaveBeenCalledWith(ID, ["analytics"]);
  rerender(view());
  tapRow(saved("results:analytics:table:public.orders_archive"));
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "orders_archive" }, "data", "analytics", "table");
  expect(onOpened).toHaveBeenCalledWith("results");
});
