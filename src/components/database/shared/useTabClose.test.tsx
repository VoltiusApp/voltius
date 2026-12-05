// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import { useDatabaseStore, type DbTabInit } from "@/stores/databaseStore";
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
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("closing a running import's tab asks about the import, not a query", () => {
  render(<Harness tabId={running({ name: "Import CSV", tool: { kind: "import", table: null } })} />);
  fireEvent.click(screen.getByText("close"));
  expect(screen.getByText("database.tabs.close.importRunningTitle")).toBeTruthy();
  expect(screen.getByText("database.tabs.close.importRunningMessage")).toBeTruthy();
});

test("closing a running query's tab still asks about its query", () => {
  render(<Harness tabId={running({ name: "Query 2" })} />);
  fireEvent.click(screen.getByText("close"));
  expect(screen.getByText("database.tabs.close.runningTitle")).toBeTruthy();
});
