// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${Object.values(o).join(",")}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: ({ icon }: { icon: string }) => <i data-icon={icon} /> }));
vi.mock("@/hooks/useAllConnections", () => ({ useConnection: () => undefined }));

import type { Connection } from "@/types";
import { useDatabaseStore, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { DatabaseStatusStrip } from "./DatabaseStatusStrip";

const ID = "s1";
const connection = (readOnly = false) =>
  ({ id: "c1", name: "shop", host: "db.local", database: { engine: "postgres", database: "shop", read_only: readOnly } }) as Connection;

const setSession = (patch: Partial<DbSessionState>, tab: Partial<DbQueryTab> = {}) => useDatabaseStore.setState((s) => {
  const cur = s.sessions[ID];
  return { sessions: { ...s.sessions, [ID]: { ...cur, ...patch, tabs: cur.tabs.map((t) => ({ ...t, ...tab })) } } };
});

const show = (readOnly = false) => render(
  <DatabaseStatusStrip
    sessionId={ID}
    session={useDatabaseStore.getState().sessions[ID]}
    connection={connection(readOnly)}
    status="connected"
    visible
  />,
);

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const { setManualCommit, endTransaction } = useDatabaseStore.getState();

afterEach(cleanup);

beforeEach(() => {
  useDatabaseStore.setState({ sessions: {}, setManualCommit, endTransaction });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("without a transaction it shows the commit mode, engine and database", () => {
  show();
  button("database.transaction.mode.auto");
  screen.getByText(DATABASE_ENGINE.postgres.label);
  screen.getByText("shop");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("button", { name: "database.transaction.commit" })).toBeNull();
});

test("picking Manual commit in the mode menu turns it on", () => {
  const spy = vi.fn();
  useDatabaseStore.setState({ setManualCommit: spy });
  show();
  const mode = button("database.transaction.mode.auto");
  expect(mode.getAttribute("aria-haspopup")).toBe("menu");
  expect(mode.getAttribute("aria-expanded")).toBe("false");
  expect(mode.querySelector('[data-icon="lucide:chevron-up"]')).not.toBeNull();
  fireEvent.click(mode);
  expect(mode.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(button(/^database\.transaction\.mode\.manual/));
  expect(spy).toHaveBeenCalledWith(ID, true);
  expect(mode.getAttribute("aria-expanded")).toBe("false");
});

test("an open transaction shows its statements, and Commit ends it", () => {
  const spy = vi.fn(async () => {});
  useDatabaseStore.setState({ endTransaction: spy });
  setSession({ manualCommit: true, transactions: { "": 3 } });
  show();
  expect(screen.getByRole("status").textContent).toBe("database.transaction.open:3");
  expect(button("database.transaction.rollback").getAttribute("aria-haspopup")).toBeNull();
  const commit = button("database.transaction.commit");
  expect(commit.querySelector('[data-icon="lucide:chevron-up"]')).toBeNull();
  fireEvent.click(commit);
  expect(spy).toHaveBeenCalledWith(ID, true);
});

test("transactions open on other databases are counted apart", () => {
  setSession({ manualCommit: true, transactions: { "": 1, analytics: 2, logs: 4 } });
  show();
  screen.getByText("database.transaction.others:2");
});

test("a read-only host greys the mode out with the reason", () => {
  show(true);
  const mode = button("database.transaction.mode.auto");
  expect(mode.getAttribute("aria-disabled")).toBe("true");
  expect(mode.getAttribute("title")).toBe("database.transaction.lock.readOnly");
});

test("a running query greys Commit out until it finishes", () => {
  const spy = vi.fn(async () => {});
  useDatabaseStore.setState({ endTransaction: spy });
  setSession({ manualCommit: true, transactions: { "": 2 } }, { runStartedAt: 1, runOwner: "user", runKind: "query" });
  show();
  const commit = button("database.transaction.commit");
  expect(commit.getAttribute("aria-disabled")).toBe("true");
  expect(commit.getAttribute("title")).toBe("database.transaction.lock.busy");
  fireEvent.click(commit);
  expect(spy).not.toHaveBeenCalled();
  screen.getByText("database.activity.running");
});

test("a table export shows the table and its rows so far", () => {
  setSession({ tableExport: { table: "orders", rows: 500 } });
  show();
  screen.getByText("database.activity.exporting:orders,500");
});
