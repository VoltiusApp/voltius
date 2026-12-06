// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import { useDatabaseStore, type DbTabInit } from "@/stores/databaseStore";
import { useDatabaseDesignStore } from "@/stores/databaseDesignStore";
import { useTabClose } from "./QueryLibrary";

const ID = "s1";

function Harness({ tabId }: { tabId: string }) {
  const { request, confirm } = useTabClose(ID);
  const tab = useDatabaseStore((s) => s.sessions[ID].tabs.find((t) => t.id === tabId)!);
  return (
    <>
      <button type="button" onClick={() => request(tab)}>close</button>
      {confirm}
    </>
  );
}

const running = (init: DbTabInit) => {
  const store = useDatabaseStore.getState();
  const id = store.addTab(ID, init);
  store.setToolRunning(ID, id, true);
  return id;
};

afterEach(cleanup);
beforeEach(() => {
  useDatabaseDesignStore.setState({ designs: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("closing a running import's tab asks about the import, not a query", () => {
  render(<Harness tabId={running({ name: "Import CSV", tool: { kind: "import", table: null, schema: null } })} />);
  fireEvent.click(screen.getByText("close"));
  expect(screen.getByText("database.tabs.close.importRunningTitle")).toBeTruthy();
  expect(screen.getByText("database.tabs.close.importRunningMessage")).toBeTruthy();
});

test("closing a running query's tab still asks about its query", () => {
  render(<Harness tabId={running({ name: "Query 2" })} />);
  fireEvent.click(screen.getByText("close"));
  expect(screen.getByText("database.tabs.close.runningTitle")).toBeTruthy();
});

test("closing a tab with a design asks first, and closing it drops the design", async () => {
  const id = useDatabaseStore.getState().addTab(ID, { name: "New table", tool: { kind: "new-table", table: null, schema: "public" } });
  useDatabaseDesignStore.getState().create(id, "postgres", "public");
  useDatabaseDesignStore.getState().change(id, (d) => ({ ...d, name: "orders" }));
  render(<Harness tabId={id} />);
  fireEvent.click(screen.getByText("close"));
  expect(screen.getByText("database.tabs.close.designTitle")).toBeTruthy();
  expect(screen.getByText("database.tabs.close.designMessage")).toBeTruthy();
  expect(useDatabaseStore.getState().sessions[ID].tabs.some((t) => t.id === id)).toBe(true);
  fireEvent.click(screen.getByText("database.tabs.close.confirm"));
  await waitFor(() => expect(useDatabaseDesignStore.getState().designs[id]).toBeUndefined());
  expect(useDatabaseStore.getState().sessions[ID].tabs.some((t) => t.id === id)).toBe(false);
});

test("closing a tab while its table changes apply asks about those changes, not a query", () => {
  const id = running({ name: "orders", table: { schema: "public", table: "orders" } });
  useDatabaseDesignStore.getState().create(id, "postgres", "public");
  useDatabaseDesignStore.setState((s) => ({ designs: { ...s.designs, [id]: { ...s.designs[id], applying: true } } }));
  render(<Harness tabId={id} />);
  fireEvent.click(screen.getByText("close"));
  expect(screen.getByText("database.tabs.close.designRunningTitle")).toBeTruthy();
  expect(screen.getByText("database.tabs.close.designRunningMessage")).toBeTruthy();
});
