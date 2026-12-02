import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ObjectRef, TableDetails } from "@/lib/database/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => <span /> }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key, language: "en" } }));

const catalog = vi.hoisted(() => ({
  details: null as TableDetails | null,
  requested: [] as (ObjectRef | null)[],
  invalidate: vi.fn(),
  reload: vi.fn(),
}));
vi.mock("@/stores/databaseCatalogStore", () => ({
  useTableDetails: (_session: unknown, ref: ObjectRef | null) => {
    catalog.requested.push(ref);
    return ref && catalog.details
      ? { status: "ready", data: catalog.details, reload: catalog.reload }
      : { status: "idle", reload: catalog.reload };
  },
  useObjects: () => ({ status: "ready", data: [], reload: vi.fn() }),
  useSchemas: () => ({ status: "ready", data: [{ name: "public", isDefault: true }], reload: vi.fn() }),
  invalidateCatalog: catalog.invalidate,
  fetchTableDetails: vi.fn(),
}));
// The heavy views have their own tests; here they only need to show which one is mounted.
vi.mock("./DataView", () => ({ DataView: () => <p>data-view</p> }));
vi.mock("./DdlView", () => ({ DdlView: () => <p>ddl-view</p> }));
vi.mock("./RelationsView", () => ({ RelationsView: () => <p>relations-view</p> }));
vi.mock("./designer/TableDesigner", () => ({
  TableDesigner: ({ details }: { details: TableDetails | null }) => <p>{details ? "design-view" : "new-table-designer"}</p>,
}));

import { useDatabaseWorkbench, type TableTab } from "@/stores/databaseWorkbenchStore";
import { TableTabView } from "./TableTabView";
import { viewsFor } from "./TableSubTabs";

const details: TableDetails = {
  ref: { schema: "public", name: "orders", kind: "table" },
  columns: [
    { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: null, collation: null, primaryKeyOrdinal: 1, writable: false, autoIncrement: true },
    { name: "total_amount", type: "numeric(12,2)", nullable: true, defaultValue: "0", comment: "gross", collation: null, primaryKeyOrdinal: 0, writable: true, autoIncrement: false },
  ],
  primaryKey: ["id"],
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  constraints: [],
  triggers: [],
  comment: null,
  rowEstimate: 1200,
};

function Host() {
  const session = useDatabaseWorkbench((s) => s.sessions[0]);
  const tab = session?.tabs.find((t): t is TableTab => t.kind === "table");
  return session && tab ? <TableTabView session={session} tab={tab} /> : null;
}

function openTable(object: ObjectRef, view: TableTab["view"] = "data") {
  const store = useDatabaseWorkbench.getState();
  store.addSession(
    { id: "s1", name: "shop", engine: "postgresql", writable: true, database: "shop", serverVersion: "PostgreSQL 16" },
    { environment: "" },
  );
  store.openTab("s1", { kind: "table", title: object.name || "new", object, view });
}

const activeView = () => (useDatabaseWorkbench.getState().sessions[0].tabs.find((t) => t.kind === "table") as TableTab).view;

beforeEach(() => {
  catalog.details = details;
  catalog.requested = [];
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
});
afterEach(cleanup);

describe("TableTabView", () => {
  test("a table offers all five views and switches on click", async () => {
    const user = userEvent.setup();
    openTable(details.ref);
    render(<Host />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "database.table.views.data",
      "database.table.views.structure",
      "database.table.views.ddl",
      "database.table.views.relations",
      "database.table.views.design",
    ]);
    expect(screen.getByText("data-view")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: /views\.structure/ }));
    expect(activeView()).toBe("structure");
    expect(screen.getByRole("tab", { name: /views\.structure/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("total_amount")).toBeTruthy();
    // Data stays mounted (pending edits survive) but hidden.
    expect(screen.getByText("data-view").closest("[role=tabpanel]")?.hasAttribute("hidden")).toBe(true);
  });

  test("Alt+digit and arrow keys switch views", () => {
    openTable(details.ref);
    render(<Host />);
    act(() => {
      fireEvent.keyDown(screen.getByText("data-view"), { key: "3", code: "Digit3", altKey: true });
    });
    expect(activeView()).toBe("ddl");
    expect(screen.getByText("ddl-view")).toBeTruthy();
    act(() => {
      fireEvent.keyDown(screen.getByRole("tab", { name: /views\.ddl/ }), { key: "ArrowRight" });
    });
    expect(activeView()).toBe("relations");
    expect(screen.getByText("relations-view")).toBeTruthy();
  });

  test("views get data, structure and DDL; routines only DDL", () => {
    expect(viewsFor("view", false)).toEqual(["data", "structure", "ddl"]);
    expect(viewsFor("materialized-view", false)).toEqual(["data", "structure", "ddl"]);
    expect(viewsFor("function", false)).toEqual(["ddl"]);
    expect(viewsFor("trigger", false)).toEqual(["ddl"]);
  });

  test("a function opens straight into DDL without loading table details", () => {
    openTable({ schema: "public", name: "calc_total", kind: "function" }, "data");
    render(<Host />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("ddl-view")).toBeTruthy();
    expect(catalog.requested.every((ref) => ref === null)).toBe(true);
  });

  test("a new table only shows the designer", () => {
    catalog.details = null;
    openTable({ schema: "public", name: "", kind: "table" }, "design");
    render(<Host />);
    expect(screen.getByText("database.table.newTable")).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("new-table-designer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "database.table.actions.menu" })).toBeNull();
  });

  test("shows a loading state until the structure arrives", () => {
    catalog.details = null;
    openTable(details.ref, "structure");
    render(<Host />);
    expect(screen.getByText("database.shared.loading")).toBeTruthy();
  });
});
