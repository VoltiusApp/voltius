// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("../shared/SqlEditor", () => ({ SqlPreview: ({ text }: { text: string }) => <pre data-sql>{text}</pre> }));
// vi.mock factories hoist per file, so this repeats databaseDesignStore.test.ts's backend mock.
const db = vi.hoisted(() => ({
  dbDesignPlan: vi.fn(),
  dbDesignApply: vi.fn(),
  dbDescribeTable: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);

import type { Connection, DatabaseEngine } from "@/types";
import type { DbDesignPlan } from "@/services/database";
import { removeItem } from "@/lib/database/designModel";
import { column } from "@/lib/database/erTestFixtures";
import { sqlScript } from "@/lib/database/sql";
import { useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseDesignStore } from "@/stores/databaseDesignStore";
import { ID } from "../shared/filterTestFixtures";
import { editing, host, orders, planOf } from "./designerTestFixtures";
import { TableDesigner } from "./TableDesigner";

function Designer({ tabId, connection = host() }: { tabId: string; connection?: Connection }) {
  const session = useDbSession(ID);
  return session ? <TableDesigner sessionId={ID} tabId={tabId} session={session} connection={connection} /> : null;
}

const fields = (name: string) => screen.getAllByRole("textbox", { name }) as HTMLInputElement[];
const section = (key: string) => document.querySelector<HTMLElement>(`[data-design-section="${key}"]`)!;

async function reviewed(plan: DbDesignPlan, engine: DatabaseEngine = "postgres") {
  const tabId = editing(engine);
  useDatabaseDesignStore.getState().change(tabId, (d) => removeItem(d, "column", "c1"));
  db.dbDesignPlan.mockResolvedValueOnce(plan);
  await useDatabaseDesignStore.getState().review(ID, tabId);
  return tabId;
}

const DROP = "ALTER TABLE public.orders DROP COLUMN total";
const applyButton = () => document.querySelector<HTMLButtonElement>("[data-design-apply]")!;
const confirmButton = () => {
  const buttons = screen.getAllByRole("button", { name: "database.workspace.edit.apply" });
  return buttons[buttons.length - 1];
};
const design = (tabId: string) => useDatabaseDesignStore.getState().designs[tabId];

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  for (const mock of [db.dbDesignPlan, db.dbDesignApply, db.dbDescribeTable]) mock.mockReset();
  db.dbDescribeTable.mockResolvedValue(orders());
});

test("editing a column and reviewing shows the planned SQL", async () => {
  const tabId = editing("postgres");
  const statement = "ALTER TABLE public.orders RENAME COLUMN total TO amount";
  db.dbDesignPlan.mockResolvedValueOnce(planOf([statement], { renames: [{ what: "column", from: "total", to: "amount" }] }));
  render(<Designer tabId={tabId} />);
  const review = document.querySelector<HTMLButtonElement>("[data-design-review]")!;
  expect(review.title).toBe("database.design.noChanges");
  fireEvent.change(fields("database.table.head.name")[1], { target: { value: "amount" } });
  expect(review.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(review);
  await waitFor(() => expect(screen.getByText(`${statement};`)).toBeTruthy());
  expect(db.dbDesignPlan).toHaveBeenCalledWith(ID, null, expect.objectContaining({
    original: "orders",
    columns: [expect.objectContaining({ original: 0, name: "id" }), expect.objectContaining({ original: 1, name: "amount" })],
  }));
  expect(screen.getByText("database.design.review.title")).toBeTruthy();
  expect(within(document.querySelector<HTMLElement>("[data-design-changes]")!).getByText("database.design.rename.column")).toBeTruthy();
});

test("Escape in a field puts back what it held before", () => {
  const tabId = editing("postgres");
  render(<Designer tabId={tabId} />);
  const total = fields("database.table.head.name")[1];
  fireEvent.focus(total);
  fireEvent.change(total, { target: { value: "amount" } });
  fireEvent.keyDown(total, { key: "Escape" });
  expect(fields("database.table.head.name")[1].value).toBe("total");
});

test("a validation issue greys Review & apply out with its reason", () => {
  const tabId = editing("postgres");
  render(<Designer tabId={tabId} />);
  fireEvent.change(fields("database.table.head.name")[1], { target: { value: "" } });
  const review = document.querySelector<HTMLButtonElement>("[data-design-review]")!;
  expect(review.getAttribute("aria-disabled")).toBe("true");
  expect(review.title).toBe("database.design.issue.columnName");
  fireEvent.click(review);
  expect(db.dbDesignPlan).not.toHaveBeenCalled();
});

test("non-editable index is read-only with a reason", () => {
  const index = {
    name: "orders_lower_idx", columns: ["lower(total)"], unique: false, primary: false, method: "btree",
    definition: "CREATE INDEX orders_lower_idx ON public.orders USING btree (lower(total))", included: [], filter: null,
  };
  const tabId = editing("postgres", orders({ indexes: [index] }));
  render(<Designer tabId={tabId} />);
  const row = section("indexes").querySelector<HTMLElement>("[data-design-row]")!;
  expect(row.getAttribute("data-design-state")).toBe("locked");
  expect(row.querySelector<HTMLElement>("[data-design-locked]")!.title).toBe("database.design.reason.notEditable");
  const name = within(row).getByRole("textbox", { name: "database.table.head.name" }) as HTMLInputElement;
  expect(name.value).toBe("orders_lower_idx");
  expect(name.readOnly).toBe(true);
  expect(name.getAttribute("aria-disabled")).toBe("true");
  expect(row.textContent).toContain("lower(total)");
  expect(within(row).queryByRole("button", { name: "common.action.remove" })).toBeNull();
});

test("comment field greyed on SQLite", () => {
  const tabId = editing("sqlite");
  render(<Designer tabId={tabId} />);
  const [table, ...columns] = fields("database.design.head.comment");
  expect(table.getAttribute("aria-disabled")).toBe("true");
  expect(table.title).toBe("database.design.reason.commentSqlite");
  expect(columns.every((c) => c.getAttribute("aria-disabled") === "true")).toBe(true);
});

test("comments stay editable on PostgreSQL", () => {
  const tabId = editing("postgres");
  render(<Designer tabId={tabId} />);
  expect(fields("database.design.head.comment").every((c) => c.getAttribute("aria-disabled") === null)).toBe(true);
});

test("removing an existing column strikes it through until restored", () => {
  const tabId = editing("postgres");
  render(<Designer tabId={tabId} />);
  const row = () => section("columns").querySelectorAll<HTMLElement>("[data-design-row]")[1];
  fireEvent.click(within(row()).getByRole("button", { name: "common.action.remove" }));
  expect(row().getAttribute("data-design-state")).toBe("deleted");
  expect(within(row()).getByRole("textbox", { name: "database.table.head.name" }).getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(within(row()).getByRole("button", { name: "database.design.restore" }));
  expect(row().getAttribute("data-design-state")).toBe("clean");
});

test("blocked plan disables apply with its reason", async () => {
  const tabId = await reviewed(planOf([DROP], { blocked: { kind: "renameThenChange", column: "total" } }));
  render(<Designer tabId={tabId} />);
  expect(document.querySelector("[data-design-blocked]")?.textContent).toBe("database.schemaDiff.note.renameThenChange");
  expect(document.querySelector("[data-design-transactional]")).toBeNull();
  expect(applyButton().getAttribute("aria-disabled")).toBe("true");
  expect(applyButton().title).toBe("database.schemaDiff.note.renameThenChange");
  fireEvent.click(applyButton());
  expect(screen.queryByText("database.workspace.edit.productionTitle")).toBeNull();
  expect(db.dbDesignApply).not.toHaveBeenCalled();
});

test("production host confirms before apply", async () => {
  const tabId = await reviewed(planOf([DROP]));
  db.dbDesignApply.mockResolvedValueOnce({ done: 1, error: null, remaining: [] });
  render(<Designer tabId={tabId} connection={host({ environment: "production" })} />);
  fireEvent.click(applyButton());
  expect(screen.getByText("database.workspace.edit.productionTitle")).toBeTruthy();
  expect(screen.getByText("database.design.review.productionMessage")).toBeTruthy();
  expect(db.dbDesignApply).not.toHaveBeenCalled();
  fireEvent.click(confirmButton());
  await waitFor(() => expect(db.dbDesignApply).toHaveBeenCalledWith(ID, null, expect.objectContaining({ original: "orders" }), [DROP], expect.any(String)));
  await waitFor(() => expect(design(tabId)).toBeUndefined());
});

test("data-losing note asks on every host", async () => {
  const dropped = { changes: [{ kind: "columnRemoved" as const, column: "total" }], notes: [{ kind: "dropsColumnData" as const, column: "total" }] };
  const tabId = await reviewed(planOf([DROP], dropped));
  db.dbDesignApply.mockResolvedValueOnce({ done: 1, error: null, remaining: [] });
  render(<Designer tabId={tabId} />);
  expect(document.querySelector("[data-design-note=dropsColumnData]")?.textContent).toBe("database.design.note.dropsColumnData");
  fireEvent.click(applyButton());
  expect(screen.getByText("database.design.review.dropsTitle")).toBeTruthy();
  expect(screen.getByText("database.design.review.dropsMessage")).toBeTruthy();
  expect(db.dbDesignApply).not.toHaveBeenCalled();
  fireEvent.click(confirmButton());
  await waitFor(() => expect(db.dbDesignApply).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(design(tabId)).toBeUndefined());
});

test("a plain change on a host that isn't production applies without asking", async () => {
  const tabId = await reviewed(planOf([DROP]));
  db.dbDesignApply.mockResolvedValueOnce({ done: 1, error: null, remaining: [] });
  render(<Designer tabId={tabId} />);
  fireEvent.click(applyButton());
  await waitFor(() => expect(db.dbDesignApply).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("database.workspace.edit.productionTitle")).toBeNull();
  await waitFor(() => expect(design(tabId)).toBeUndefined());
});

test("apply error stays in the review", async () => {
  const tabId = await reviewed(planOf([DROP]));
  db.dbDesignApply.mockRejectedValueOnce(new Error("lock timeout on orders"));
  render(<Designer tabId={tabId} />);
  fireEvent.click(applyButton());
  await waitFor(() => expect(screen.getByText("lock timeout on orders")).toBeTruthy());
  expect(screen.getByText(`${DROP};`)).toBeTruthy();
  expect(applyButton().getAttribute("aria-disabled")).toBeNull();
  expect(design(tabId)).toMatchObject({ applying: false, plan: expect.objectContaining({ statements: [DROP] }) });
});

test("partial outcome offers the remaining statements as a query", async () => {
  const [first, second] = ["ALTER TABLE orders ADD COLUMN a int", "ALTER TABLE orders ADD COLUMN b int"];
  const tabId = await reviewed(planOf([first, second], { notes: [{ kind: "implicitCommit" }], transactional: false }), "mysql");
  db.dbDesignApply.mockResolvedValueOnce({ done: 1, error: "Duplicate column name 'b'", remaining: [second] });
  render(<Designer tabId={tabId} />);
  expect(document.querySelector("[data-design-note=implicitCommit]")).not.toBeNull();
  fireEvent.click(applyButton());
  await waitFor(() => expect(design(tabId)).toMatchObject({ plan: null, ran: [first], outcome: { done: 1 } }));
  expect(document.querySelector("[data-design-outcome]")?.textContent).toBe("database.design.outcome.partial");
  expect(screen.getByText("Duplicate column name 'b'")).toBeTruthy();
  expect(screen.getByText(`${first};`)).toBeTruthy();
  expect(screen.getByText(`${second};`)).toBeTruthy();
  fireEvent.click(document.querySelector("[data-design-open-remaining]")!);
  const { tabs } = useDatabaseStore.getState().sessions[ID];
  expect(tabs[tabs.length - 1]).toMatchObject({ name: "database.design.outcome.remainingTab", text: `${second};` });
  expect(document.querySelector("[data-design-review-dialog]")).toBeNull();
});

test("Escape in the confirm keeps the review open", async () => {
  const tabId = await reviewed(planOf([DROP]));
  render(<Designer tabId={tabId} connection={host({ environment: "production" })} />);
  fireEvent.click(applyButton());
  expect(screen.getByText("database.workspace.edit.productionTitle")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByText("database.workspace.edit.productionTitle")).toBeNull();
  expect(document.querySelector("[data-design-review-dialog]")).not.toBeNull();
  expect(design(tabId).plan).not.toBeNull();
  expect(db.dbDesignApply).not.toHaveBeenCalled();
});

test("Ctrl+S reviews the changes, but not again while the review is open", async () => {
  const tabId = editing("postgres");
  db.dbDesignPlan.mockResolvedValueOnce(planOf([DROP]));
  render(<Designer tabId={tabId} />);
  fireEvent.change(fields("database.table.head.name")[1], { target: { value: "amount" } });
  fireEvent.keyDown(document.querySelector("[data-db-designer]")!, { key: "s", ctrlKey: true });
  await waitFor(() => expect(document.querySelector("[data-design-review-dialog]")).not.toBeNull());
  fireEvent.keyDown(document.querySelector("[data-design-review-dialog]")!, { key: "s", ctrlKey: true });
  expect(db.dbDesignPlan).toHaveBeenCalledTimes(1);
});

test("a new foreign key's target columns wait for a table, and say so", () => {
  const tabId = editing("postgres");
  render(<Designer tabId={tabId} />);
  fireEvent.click(document.querySelector("[data-design-add=foreignKey]")!);
  const targets = screen.getByRole("button", { name: "database.design.head.referencedColumns" });
  expect(targets.getAttribute("aria-disabled")).toBe("true");
  expect(targets.title).toBe("database.design.reason.pickTableFirst");
});

test("a SQLite rebuild shows what runs and confirms naming the dropped column", async () => {
  const plan = planOf([DROP], { rebuild: true, changes: [{ kind: "columnRemoved", column: "total" }] });
  const tabId = await reviewed(plan, "sqlite");
  render(<Designer tabId={tabId} />);
  fireEvent.click(applyButton());
  expect(screen.getByText("database.design.review.dropsTitle")).toBeTruthy();
  expect(screen.getByText("database.design.review.dropsMessage database.design.review.rebuildMessage")).toBeTruthy();
});

test("Open as query takes the script written to run by hand, while the preview shows what runs", async () => {
  const script = ["PRAGMA foreign_keys=0", "BEGIN", DROP, "COMMIT", "PRAGMA foreign_keys=1"];
  const tabId = await reviewed(planOf([DROP], { script, rebuild: true }), "sqlite");
  render(<Designer tabId={tabId} />);
  expect(document.querySelector("[data-design-sql]")?.textContent).toBe(sqlScript([DROP]));
  fireEvent.click(document.querySelector("[data-design-open]")!);
  const { tabs } = useDatabaseStore.getState().sessions[ID];
  expect(tabs[tabs.length - 1]).toMatchObject({ name: "database.design.review.scriptTab", text: sqlScript(script) });
});

test("the review says when the changes run in one transaction", async () => {
  const tabId = await reviewed(planOf([DROP]));
  render(<Designer tabId={tabId} />);
  expect(document.querySelector("[data-design-transactional]")?.textContent).toBe("database.design.review.transactional");
  cleanup();
  const mysql = await reviewed(planOf([DROP], { transactional: false, notes: [{ kind: "implicitCommit" }] }), "mysql");
  render(<Designer tabId={mysql} />);
  expect(document.querySelector("[data-design-transactional]")).toBeNull();
  expect(document.querySelector("[data-design-note=implicitCommit]")).not.toBeNull();
});

test("a generated column shows its expression read-only, and keeps its name and comment where the engine comments apart", () => {
  const extra = "GENERATED ALWAYS AS (id * 2) STORED";
  const generatedRow = (engine: DatabaseEngine) => {
    cleanup();
    const tabId = editing(engine, orders({ columns: [...orders().columns, column("doubled", { extra })] }));
    render(<Designer tabId={tabId} />);
    const row = within(section("columns").querySelectorAll<HTMLElement>("[data-design-row]")[2]);
    return (name: string) => row.getByRole("textbox", { name }) as HTMLInputElement;
  };
  const field = generatedRow("postgres");
  expect(field("database.design.head.default").value).toBe(extra);
  for (const name of ["database.table.head.type", "database.design.head.default"]) {
    expect(field(name).getAttribute("aria-disabled")).toBe("true");
    expect(field(name).title).toBe("database.design.reason.generated");
  }
  for (const name of ["database.table.head.name", "database.design.head.comment"]) expect(field(name).getAttribute("aria-disabled")).toBeNull();
  expect(generatedRow("mysql")("database.design.head.comment").title).toBe("database.design.reason.generated");
});
