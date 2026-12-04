// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { useDatabaseStore, type DbQueryTab } from "@/stores/databaseStore";
import { TabDatabaseError } from "./SchemaLoadState";

const ID = "s1";
const session = () => useDatabaseStore.getState().sessions[ID];
const onTab = (tab: Partial<DbQueryTab>) => useDatabaseStore.setState((s) => {
  const cur = s.sessions[ID];
  const next = { ...cur, databases: { default: "shop", names: ["shop", "a"], complete: true }, tabs: cur.tabs.map((t) => ({ ...t, ...tab })) };
  return { sessions: { ...s.sessions, [ID]: next } };
});

const loadSchemaOf = useDatabaseStore.getState().loadSchema;

afterEach(cleanup);

beforeEach(() => {
  useDatabaseStore.setState({ sessions: {}, loadSchema: loadSchemaOf });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("a query tab on a gone database says so and opens the picker", () => {
  onTab({ database: "gone" });
  const onPick = vi.fn();
  render(<TabDatabaseError sessionId={ID} session={session()} className="" onPick={onPick} />);
  screen.getByText(/database\.workspace\.toolbar\.databaseGone:gone/);
  fireEvent.click(screen.getByRole("button", { name: "database.workspace.toolbar.pickDatabase" }));
  expect(onPick).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "common.action.retry" })).toBeNull();
});

test("a schema that failed to load offers a retry that reloads it", () => {
  onTab({ database: "a" });
  const loadSchema = vi.fn(async () => {});
  useDatabaseStore.setState((s) => ({
    loadSchema,
    sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: { a: { tree: null, loading: false, error: new Error("connection lost") } } } },
  }));
  render(<TabDatabaseError sessionId={ID} session={session()} className="" onPick={() => {}} />);
  screen.getByText(/connection lost/);
  screen.getByRole("button", { name: "database.workspace.toolbar.pickDatabase" });
  fireEvent.click(screen.getByRole("button", { name: "common.action.retry" }));
  expect(loadSchema).toHaveBeenCalledWith(ID, "a", true);
});

test("a table tab shows the same error without a way to pick", () => {
  onTab({ database: "gone", table: { schema: "public", table: "orders" } });
  render(<TabDatabaseError sessionId={ID} session={session()} className="" onPick={() => {}} />);
  screen.getByText(/database\.workspace\.toolbar\.databaseGone:gone/);
  expect(screen.queryByRole("button")).toBeNull();
});

test("nothing while the tab's database is listed", () => {
  onTab({ database: "a" });
  const { container } = render(<TabDatabaseError sessionId={ID} session={session()} className="" onPick={() => {}} />);
  expect(container.textContent).toBe("");
});
