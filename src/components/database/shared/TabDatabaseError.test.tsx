// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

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

beforeEach(() => {
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("a query tab on a gone database says so and opens the picker", () => {
  onTab({ database: "gone" });
  const onPick = vi.fn();
  render(<TabDatabaseError sessionId={ID} session={session()} className="" onPick={onPick} />);
  screen.getByText(/database\.workspace\.toolbar\.databaseGone:gone/);
  fireEvent.click(screen.getByRole("button", { name: "database.workspace.toolbar.pickDatabase" }));
  expect(onPick).toHaveBeenCalledOnce();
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
