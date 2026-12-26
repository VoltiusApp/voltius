// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null, getIcon: () => null, buildIcon: vi.fn() }));
const db = vi.hoisted(() => ({
  dbSchemaSnapshot: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({ saveFileVia: vi.fn(), exportTextFile: vi.fn(async (_name: string, _content: string) => true) }));
vi.mock("@/services/saveFile", () => files);
const dagre = vi.hoisted(() => ({ loadDagre: vi.fn() }));
vi.mock("@/lib/database/loadDagre", () => dagre);

import type { Connection } from "@/types";
import type { DbSchemaSnapshot, DbSnapshotProgress } from "@/services/database";
import type { TableRef } from "@/lib/database/sql";
import { loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { SHOP_TABLES, shopSnapshot } from "@/lib/database/erTestFixtures";
import { erId } from "@/lib/database/erLayout";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseErStore } from "@/stores/databaseErStore";
import { useUIStore } from "@/stores/uiStore";
import { held } from "@/test/held";
import { ErDiagramTool } from "./ErDiagramTool";

const ID = "s1";
const openTable = vi.fn(async (..._args: unknown[]) => {});

const snapshot = shopSnapshot();
const LOADS = { timeout: 5000 };

function Tool({ layout = "desktop" }: { layout?: "desktop" | "mobile" }) {
  const session = useDbSession(ID);
  if (!session) return null;
  const connection = { id: "c1", name: "crm", host: "db", port: 5432, database: { engine: "postgres" } } as Connection;
  return <ErDiagramTool sessionId={ID} session={session} tab={activeTab(session)} connection={connection} connected layout={layout} />;
}

const open = (focus: TableRef | null = null, layout: "desktop" | "mobile" = "desktop") => {
  useDatabaseStore.getState().openTool(ID, "er-diagram", { table: focus });
  render(<Tool layout={layout} />);
};
const drawn = async (focus: TableRef | null = null) => {
  db.dbSchemaSnapshot.mockResolvedValueOnce(snapshot);
  open(focus);
  await waitFor(() => expect(document.querySelectorAll("[data-er-node]").length).toBeGreaterThan(0), LOADS);
};
const nodes = () => [...document.querySelectorAll("[data-er-node]")].map((n) => n.getAttribute("data-er-node"));
const node = (name: string) => document.querySelector<SVGGElement>(`[data-er-node="${name}"]`)!;
const focusedNodes = () => [...document.querySelectorAll("[data-er-focused]")].map((n) => n.getAttribute("data-er-node"));
const action = (name: string) => document.querySelector<HTMLButtonElement>(`[data-er-action="${name}"]`)!;

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  db.dbSchemaSnapshot.mockReset();
  dagre.loadDagre.mockReset();
  dagre.loadDagre.mockImplementation(() => vi.importActual("@dagrejs/dagre"));
  useDatabaseErStore.setState({ diagrams: {} });
  useDatabaseStore.setState({ sessions: {}, openTable });
  useDatabaseStore.getState().ensure(ID, "postgres");
  useDatabaseStore.setState((s) => ({
    sessions: {
      ...s.sessions,
      [ID]: {
        ...s.sessions[ID],
        databases: { default: "crm", names: ["crm"], complete: true },
        schemas: loadedSchemas([schemaNode({ tables: SHOP_TABLES.map((name) => tableNode(name)) }), schemaNode({ name: "audit" })]),
      },
    },
  }));
});

test("reads the schema with progress, then draws a box per table and a line per foreign key", async () => {
  const settle = held<DbSchemaSnapshot>(db.dbSchemaSnapshot);
  open();
  await waitFor(() => expect(db.dbSchemaSnapshot).toHaveBeenCalledTimes(1));
  const args = db.dbSchemaSnapshot.mock.calls[0][0] as { schema: string | null; database: string | null; onProgress: (p: DbSnapshotProgress) => void };
  expect(args).toMatchObject({ sessionId: ID, database: null, schema: "public" });
  act(() => args.onProgress({ objectsDone: 1, objects: 4, current: "orders" }));
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  expect(screen.getByText("database.tools.er.reading")).toBeTruthy();
  expect(document.querySelector("[data-er-canvas]")).toBeNull();
  await act(async () => settle.finish(snapshot));
  await waitFor(() => expect(nodes()).toHaveLength(4), LOADS);
  expect(nodes()).toEqual(expect.arrayContaining(SHOP_TABLES));
  expect(document.querySelectorAll("[data-er-edge]")).toHaveLength(2);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(document.querySelector("[data-er-showing]")).toBeNull();
});

test("opened from a table, draws it with its neighbours, highlighted, and says how many are hidden", async () => {
  await drawn({ schema: "public", table: "orders" });
  expect(nodes()).toHaveLength(3);
  expect(nodes()).not.toContain("notes");
  expect(focusedNodes()).toEqual(["orders"]);
  expect(document.querySelector("[data-er-showing]")?.textContent).toBe("database.tools.er.showing");
});

const findBox = () => screen.getByPlaceholderText<HTMLInputElement>("database.tools.er.find");
const search = (value: string) => fireEvent.change(findBox(), { target: { value } });
const marked = (attribute: string) => [...document.querySelectorAll(`[data-er-node][${attribute}]`)].map((n) => n.getAttribute("data-er-node")).sort();
const picked = () => useDatabaseErStore.getState().diagrams[activeTab(useDatabaseStore.getState().sessions[ID]).id].selected;
const MATCHES = ["customers", "orders"];

test("the find box keeps every matching table strong, fades the rest and steps through the matches", async () => {
  await drawn({ schema: "public", table: "orders" });
  search("  ER ");
  expect(nodes()).toHaveLength(3);
  expect(marked("data-er-match")).toEqual(MATCHES);
  expect(marked("data-er-dim")).toEqual(["invoices"]);
  expect(document.querySelector("[data-er-count]")?.textContent).toBe("terminal.search.resultCounter");
  const [first] = focusedNodes();
  expect(MATCHES).toContain(first);
  fireEvent.keyDown(findBox(), { key: "Enter" });
  const [second] = focusedNodes();
  expect(MATCHES.filter((name) => name !== first)).toEqual([second]);
  fireEvent.keyDown(findBox(), { key: "Enter" });
  expect(focusedNodes()).toEqual([first]);
  fireEvent.keyDown(findBox(), { key: "Enter", shiftKey: true });
  expect(focusedNodes()).toEqual([second]);
  fireEvent.click(action("find-next"));
  expect(focusedNodes()).toEqual([first]);
});

test("hovering a faded table lights its neighbours, and the fade comes back on leave", async () => {
  await drawn({ schema: "public", table: "orders" });
  search("er");
  fireEvent.pointerEnter(node("invoices"));
  expect(node("invoices").hasAttribute("data-er-dim")).toBe(false);
  fireEvent.pointerLeave(node("invoices"));
  expect(node("invoices").hasAttribute("data-er-dim")).toBe(true);
  const line = document.querySelector<SVGGElement>("[data-er-edge]")!;
  fireEvent.pointerEnter(line);
  expect(marked("data-er-dim")).toEqual([]);
  fireEvent.pointerLeave(line);
  expect(marked("data-er-dim")).toEqual(["invoices"]);
});

test("Escape clears the search, the fade and the counter, and leaves the focus where it was", async () => {
  await drawn({ schema: "public", table: "orders" });
  search("er");
  const focus = focusedNodes();
  fireEvent.keyDown(findBox(), { key: "Escape" });
  expect(findBox().value).toBe("");
  expect(marked("data-er-dim")).toEqual([]);
  expect(marked("data-er-match")).toEqual([]);
  expect(document.querySelector("[data-er-count]")).toBeNull();
  expect(focusedNodes()).toEqual(focus);
});

test("a search that matches nothing says so and greys out its actions", async () => {
  await drawn({ schema: "public", table: "orders" });
  search("nothing");
  expect(document.querySelector("[data-er-not-found]")).not.toBeNull();
  expect(action("only-matches").getAttribute("aria-disabled")).toBe("true");
  expect(action("find-next").getAttribute("aria-disabled")).toBe("true");
  expect(marked("data-er-match")).toEqual([]);
  expect(marked("data-er-dim")).toEqual([]);
  expect(document.querySelector("[data-er-count]")).toBeNull();
});

test("stepping carries on from the table Show more just focused", async () => {
  await drawn({ schema: "public", table: "orders" });
  search("es");
  expect(focusedNodes()).toEqual(["invoices"]);
  fireEvent.click(action("show-more"));
  await waitFor(() => expect(focusedNodes()).toEqual(["notes"]));
  fireEvent.keyDown(findBox(), { key: "Enter" });
  expect(focusedNodes()).toEqual(["invoices"]);
});

test("Only matches and Show more are greyed out while the diagram reads", async () => {
  await drawn({ schema: "public", table: "orders" });
  search("es");
  const tab = activeTab(useDatabaseStore.getState().sessions[ID]).id;
  act(() => useDatabaseErStore.setState((s) => ({ diagrams: { ...s.diagrams, [tab]: { ...s.diagrams[tab], phase: "running" } } })));
  for (const name of ["only-matches", "show-more"]) {
    expect(action(name).getAttribute("aria-disabled")).toBe("true");
    expect(action(name).getAttribute("title")).toBe("database.tools.er.reading");
  }
});

test("matching tables off the diagram are counted and shown by their button, not by Enter", async () => {
  await drawn({ schema: "public", table: "orders" });
  const before = picked();
  search("notes");
  expect(action("show-more").textContent).toBe("database.tools.er.showMore");
  expect(document.querySelector("[data-er-not-found]")).toBeNull();
  expect(document.querySelector("[data-er-count]")).toBeNull();
  fireEvent.keyDown(findBox(), { key: "Enter" });
  expect(picked()).toBe(before);
  fireEvent.click(action("show-more"));
  await waitFor(() => expect(nodes()).toContain("notes"));
  expect(nodes()).toHaveLength(4);
  expect(focusedNodes()).toEqual(["notes"]);
  expect(action("show-more")).toBeNull();
});

test("Only matches narrows the diagram to the matches and gives the earlier picks back when turned off", async () => {
  await drawn({ schema: "public", table: "orders" });
  const before = picked();
  search("er");
  const view = () => document.querySelector("[data-er-canvas] svg > g")?.getAttribute("transform");
  const framed = view();
  fireEvent.click(action("only-matches"));
  await waitFor(() => expect(nodes().sort()).toEqual(MATCHES));
  expect(view()).not.toBe(framed);
  expect(picked()).toEqual(MATCHES.map((name) => erId("public", name)));
  expect(action("only-matches").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(action("only-matches"));
  await waitFor(() => expect(nodes()).toHaveLength(3));
  expect(picked()).toEqual(before);
  expect(action("only-matches").getAttribute("aria-pressed")).toBe("false");
});

test("stepping still works after the current match leaves the diagram", async () => {
  await drawn({ schema: "public", table: "orders" });
  search("er");
  fireEvent.keyDown(findBox(), { key: "Enter" });
  const [gone] = focusedNodes();
  const kept = MATCHES.find((name) => name !== gone);
  act(() => useDatabaseErStore.getState().select(activeTab(useDatabaseStore.getState().sessions[ID]).id, [erId("public", gone!)], false));
  await waitFor(() => expect(nodes()).not.toContain(gone));
  fireEvent.keyDown(findBox(), { key: "Enter" });
  expect(focusedNodes()).toEqual([kept]);
});

test("a failed load of the layout library says so and loads it again on retry", async () => {
  dagre.loadDagre.mockRejectedValueOnce(new Error("chunk failed"));
  db.dbSchemaSnapshot.mockResolvedValueOnce(snapshot);
  open();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("database.tools.er.layoutFailed");
  expect(document.querySelector("[data-er-canvas]")).toBeNull();
  fireEvent.click(document.querySelector("[data-er-action='retry-layout']")!);
  await waitFor(() => expect(nodes()).toHaveLength(4), LOADS);
  expect(dagre.loadDagre).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("while the layout library loads, the diagram reads as loading, not empty", async () => {
  dagre.loadDagre.mockImplementationOnce(() => new Promise(() => {}));
  db.dbSchemaSnapshot.mockResolvedValueOnce(snapshot);
  open();
  await waitFor(() => expect(useDatabaseErStore.getState().diagrams[activeTab(useDatabaseStore.getState().sessions[ID]).id]?.phase).toBe("done"));
  expect(screen.getByText("database.tools.er.reading")).toBeTruthy();
  expect(action("fit").title).toBe("database.tools.er.reading");
  expect(document.querySelector("[data-er-zoom]")?.getAttribute("aria-disabled")).toBe("true");
});

test("double-clicking a box, or its open button, opens that table's data", async () => {
  await drawn();
  fireEvent.doubleClick(node("customers"));
  expect(openTable).toHaveBeenLastCalledWith(ID, { schema: "public", table: "customers" }, "data", null);
  fireEvent.click(node("invoices").querySelector("[data-er-open]")!);
  expect(openTable).toHaveBeenLastCalledWith(ID, { schema: "public", table: "invoices" }, "data", null);
});

test("Export SVG saves a standalone file with every table drawn", async () => {
  await drawn();
  fireEvent.click(action("export"));
  await waitFor(() => expect(files.exportTextFile).toHaveBeenCalledTimes(1));
  const [name, markup] = files.exportTextFile.mock.calls[0];
  expect(name).toMatch(/^crm-public-er-.*\.svg$/);
  expect(markup).toContain("<svg");
  expect(markup).toContain('xmlns="http://www.w3.org/2000/svg"');
  for (const table of SHOP_TABLES) expect(markup).toContain(`>${table}<`);
  expect(markup).not.toContain("\u0000");
});

test("the table picker draws none, then only the tables with relations", async () => {
  await drawn();
  fireEvent.click(document.querySelector("[data-er-tables]")!);
  await waitFor(() => expect(document.querySelector("[data-er-picker]")).not.toBeNull());
  fireEvent.click(document.querySelector("[data-er-bulk='none']")!);
  await waitFor(() => expect(nodes()).toHaveLength(0));
  expect(screen.getByText("database.tools.er.empty")).toBeTruthy();
  expect(action("export").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(document.querySelector("[data-er-bulk='related']")!);
  await waitFor(() => expect(nodes()).toHaveLength(3));
  fireEvent.click(document.querySelector("[data-er-pick='notes']")!);
  await waitFor(() => expect(nodes()).toHaveLength(4));
});

test("Keys only is a pressed toggle that leaves out the other columns", async () => {
  await drawn();
  const keys = action("keys");
  expect(keys.getAttribute("aria-pressed")).toBe("false");
  expect(node("notes").querySelectorAll("[data-er-row]")).toHaveLength(2);
  fireEvent.click(keys);
  expect(keys.getAttribute("aria-pressed")).toBe("true");
  expect(node("notes").querySelectorAll("[data-er-row]")).toHaveLength(1);
});

test("on a phone the tab says the diagram is for desktop and reads nothing", () => {
  open(null, "mobile");
  expect(document.querySelector("[data-er-desktop-only]")?.textContent).toContain("database.tools.er.desktopOnly");
  expect(document.querySelector("[data-er-canvas]")).toBeNull();
  expect(db.dbSchemaSnapshot).not.toHaveBeenCalled();
});

const zoomText = () => document.querySelector("[data-er-zoom]")!.textContent;

test("picking tables or Keys only keeps the zoom and position; Fit frames again", async () => {
  await drawn();
  const fitted = zoomText();
  fireEvent.click(action("zoom-in"));
  const zoomed = zoomText();
  expect(zoomed).not.toBe(fitted);
  fireEvent.click(action("keys"));
  expect(zoomText()).toBe(zoomed);
  fireEvent.click(document.querySelector("[data-er-tables]")!);
  await waitFor(() => expect(document.querySelector("[data-er-picker]")).not.toBeNull());
  fireEvent.click(document.querySelector("[data-er-pick='notes']")!);
  await waitFor(() => expect(nodes()).toHaveLength(3));
  expect(zoomText()).toBe(zoomed);
  fireEvent.click(action("fit"));
  expect(zoomText()).toBe(fitted);
});

test("a trackpad pinch zooms by the gesture's scale", async () => {
  await drawn();
  const canvas = document.querySelector<HTMLElement>("[data-er-canvas]")!;
  const percent = () => Number.parseInt(zoomText() ?? "", 10);
  const before = percent();
  const gesture = (type: string, scale: number) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { scale, clientX: 0, clientY: 0 });
    act(() => { canvas.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
  };
  gesture("gesturestart", 1);
  gesture("gesturechange", 2);
  expect(percent()).toBe(before * 2);
  gesture("gesturechange", 3);
  expect(percent()).toBe(before * 3);
  gesture("gestureend", 3);
});

test("the table picker marks a list that scrolls on", async () => {
  await drawn();
  fireEvent.click(document.querySelector("[data-er-tables]")!);
  const list = await waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-er-pick-list]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(document.querySelector("[data-er-pick-more]")).toBeNull();
  Object.defineProperties(list, { scrollHeight: { value: 400, configurable: true }, clientHeight: { value: 200, configurable: true } });
  fireEvent.scroll(list);
  expect(document.querySelector("[data-er-pick-more]")).not.toBeNull();
  Object.defineProperty(list, "scrollTop", { value: 200, configurable: true });
  fireEvent.scroll(list);
  expect(document.querySelector("[data-er-pick-more]")).toBeNull();
});

test("opened from a table, frames the table with its neighbours, no closer than 100%", async () => {
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(400);
  const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
  try {
    await drawn({ schema: "public", table: "orders" });
    const percent = Number.parseInt(zoomText() ?? "", 10);
    expect(percent).toBeGreaterThan(10);
    expect(percent).toBeLessThan(100);
  } finally {
    width.mockRestore();
    height.mockRestore();
  }
});

test("panning keeps the diagram under the pointer at a UI scale other than 100%", async () => {
  await drawn();
  const canvas = document.querySelector<HTMLElement>("[data-er-canvas]")!;
  canvas.setPointerCapture = vi.fn();
  const origin = () => canvas.querySelector('g[transform*="scale("]')!.getAttribute("transform")!.match(/-?[\d.]+/g)!.map(Number);
  const [x, y] = origin();
  useUIStore.setState({ uiScale: 1.25 });
  try {
    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 150, clientY: 125, pointerId: 1 });
    const [movedX, movedY] = origin();
    expect(movedX - x).toBeCloseTo(40);
    expect(movedY - y).toBeCloseTo(20);
  } finally {
    useUIStore.setState({ uiScale: 1 });
  }
});
