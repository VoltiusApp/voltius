// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("./SqlEditor", () => ({ SqlPreview: () => null }));

import type { DbTableDetails } from "@/services/database";
import { useDatabaseStore } from "@/stores/databaseStore";
import { schemaNode } from "@/lib/database/schemaTestFixtures";
import { ID, seedSchemas } from "./filterTestFixtures";
import { TableDetailsView } from "./TableDetailsView";

const details: DbTableDetails = {
  columns: [{ name: "id", type_name: "int4", nullable: false, primary_key: true, default: null, extra: null, comment: null }],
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

const seed = (table: string) => {
  const { tabs } = useDatabaseStore.getState().sessions[ID];
  seedSchemas([schema], { tabs: tabs.map((t) => ({ ...t, table: { schema: "public", table }, view: "structure" as const, details })) });
};

const triggersSection = (container: HTMLElement) => container.querySelector("[data-db-structure=triggers]");

afterEach(cleanup);

beforeEach(() => {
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
