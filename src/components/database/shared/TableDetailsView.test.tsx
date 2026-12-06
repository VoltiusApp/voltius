// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("./SqlEditor", () => ({ SqlPreview: () => null }));

import type { DbTableDetails } from "@/services/database";
import { useDatabaseStore } from "@/stores/databaseStore";
import { useDatabaseDesignStore } from "@/stores/databaseDesignStore";
import { schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { column } from "@/lib/database/erTestFixtures";
import { ID, connect, seedSchemas } from "./filterTestFixtures";
import { host } from "../designer/designerTestFixtures";
import { TableDetailsView, useViewActions } from "./TableDetailsView";

const details: DbTableDetails = {
  columns: [column("id", { type_name: "int4", primary_key: true })],
  indexes: [],
  constraints: [],
  comment: null,
  ddl: "",
};

const schema = schemaNode({
  triggers: [
    { name: "orders_audit", table: "orders", timing: "AFTER UPDATE" },
    { name: "users_audit", table: "users", timing: "BEFORE INSERT" },
  ],
});

const structureTabs = (table: string) =>
  useDatabaseStore.getState().sessions[ID].tabs.map((t) => ({ ...t, table: { schema: "public", table }, view: "structure" as const, details }));
const seed = (table: string) => seedSchemas([schema], { tabs: structureTabs(table) });

const triggersSection = (container: HTMLElement) => container.querySelector("[data-db-structure=triggers]");

afterEach(cleanup);

beforeEach(() => {
  useDatabaseDesignStore.setState({ designs: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test.each(["table", "list"] as const)("a trigger on the tab's table gets a Triggers section in the %s layout", (layout) => {
  seed("orders");
  const { container } = render(<TableDetailsView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} layout={layout} />);
  const section = triggersSection(container);
  expect(section?.textContent).toContain("database.table.triggers");
  expect(section?.textContent).toContain("orders_audit");
  expect(section?.textContent).toContain("AFTER UPDATE");
  expect(section?.textContent).not.toContain("users_audit");
  expect(container.textContent).toContain("database.table.triggerCount");
});

test("no Triggers section for a table without triggers", () => {
  seed("items");
  const { container } = render(<TableDetailsView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} layout="table" />);
  expect(container.querySelector("[data-db-structure=columns]")).not.toBeNull();
  expect(triggersSection(container)).toBeNull();
  expect(container.textContent).toContain("database.table.constraintCount");
  expect(container.textContent).not.toContain("database.table.triggerCount");
});

const editAction = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("[data-view-action=design]")!;
const renderStructure = (readOnly = false) =>
  render(<TableDetailsView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} layout="table" connection={host({ read_only: readOnly })} />);

test("Edit structure opens the designer on the table's details", () => {
  connect("connected");
  seed("orders");
  const { container } = renderStructure();
  const action = editAction(container);
  expect(action.textContent).toContain("database.design.edit");
  expect(action.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(action);
  const tabId = useDatabaseStore.getState().sessions[ID].tabs[0].id;
  expect(useDatabaseDesignStore.getState().designs[tabId]?.draft).toMatchObject({ name: "orders", originalName: "orders" });
});

test.each([
  ["read-only", () => connect("connected"), true, "database.design.reason.readOnly"],
  ["disconnected", () => connect("disconnected"), false, "database.design.reason.disconnected"],
  ["view", () => { connect("connected"); seedSchemas([schemaNode({ tables: [tableNode("orders", { kind: "view" })] })], { tabs: structureTabs("orders") }); }, false, "database.design.reason.view"],
  ["open transaction", () => { connect("connected"); seedSchemas([schema], { tabs: structureTabs("orders"), transactions: { "": { statements: 1, failed: false } } }); }, false, "database.design.reason.transaction"],
] as const)("Edit structure greyed with reason on a %s host or table", (_, arrange, readOnly, reason) => {
  seed("orders");
  arrange();
  const { container } = renderStructure(readOnly);
  const action = editAction(container);
  expect(action.getAttribute("aria-disabled")).toBe("true");
  expect(action.title).toBe(reason);
  fireEvent.click(action);
  expect(useDatabaseDesignStore.getState().designs).toEqual({});
});

test("Edit structure greyed with reason on mobile", () => {
  connect("connected");
  seed("orders");
  const { result } = renderHook(() => useViewActions(ID, useDatabaseStore.getState().sessions[ID], true, false));
  expect(result.current).toEqual([expect.objectContaining({ key: "design", reason: "database.design.reason.mobile" })]);
});

test("the designer replaces Structure while the tab holds a design, and Discard brings Structure back", () => {
  connect("connected");
  seed("orders");
  const { container } = renderStructure();
  fireEvent.click(editAction(container));
  expect(container.querySelector("[data-db-designer]")).not.toBeNull();
  expect(container.querySelector("[data-db-structure-view]")).toBeNull();
  fireEvent.click(container.querySelector("[data-design-discard]")!);
  expect(container.querySelector("[data-db-designer]")).toBeNull();
  expect(container.querySelector("[data-db-structure-view]")).not.toBeNull();
});
