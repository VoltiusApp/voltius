// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: object) => (o ? `${k} ${JSON.stringify(o)}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const h = vi.hoisted(() => ({ closeSessionTabs: vi.fn(), quitApp: vi.fn(async () => {}) }));
vi.mock("@/services/appQuit", () => ({ quitApp: h.quitApp }));
vi.mock("@/services/closeSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/closeSession")>()),
  closeSessionTabs: h.closeSessionTabs,
}));

import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";
import { TransactionCloseConfirm } from "./TransactionCloseConfirm";

const dbSession = (transactions: Record<string, number>) =>
  ({ transactions, databases: { default: "main", names: [] }, tabs: [] }) as unknown as DbSessionState;

beforeEach(() => {
  h.closeSessionTabs.mockClear();
  h.quitApp.mockClear();
  useDatabaseStore.setState({ sessions: { a: dbSession({ "": 1, shop: 2 }), b: dbSession({}) } });
  useTransactionCloseStore.setState({ pending: null, quit: false, cancel: null });
});

afterEach(cleanup);

describe("TransactionCloseConfirm", () => {
  test("names the databases whose transactions roll back", () => {
    useTransactionCloseStore.getState().ask(["a"]);
    render(<TransactionCloseConfirm />);
    const message = screen.getByText(/database\.transaction\.close\.message/).textContent ?? "";
    expect(message).toContain('"count":2');
    expect(message).toContain("main");
    expect(message).toContain("shop");
  });

  test("confirm force-closes the pending sessions and clears", () => {
    useTransactionCloseStore.getState().ask(["a"]);
    render(<TransactionCloseConfirm />);
    fireEvent.click(screen.getByText("database.transaction.close.confirm"));
    expect(h.closeSessionTabs).toHaveBeenCalledWith(["a"], { force: true });
    expect(useTransactionCloseStore.getState().pending).toBeNull();
  });

  test("cancel clears without closing", () => {
    useTransactionCloseStore.getState().ask(["a"]);
    render(<TransactionCloseConfirm />);
    fireEvent.click(screen.getByText("common.action.cancel"));
    expect(h.closeSessionTabs).not.toHaveBeenCalled();
    expect(useTransactionCloseStore.getState().pending).toBeNull();
  });

  test("a session whose transaction ended meanwhile closes plainly and leaves the prompt", () => {
    useTransactionCloseStore.getState().ask(["a", "b"]);
    render(<TransactionCloseConfirm />);
    expect(h.closeSessionTabs).toHaveBeenCalledWith(["b"]);
    expect(useTransactionCloseStore.getState().pending).toEqual(["a"]);
  });

  test("renders nothing and clears once no pending transaction is left", () => {
    useTransactionCloseStore.getState().ask(["b"]);
    render(<TransactionCloseConfirm />);
    expect(screen.queryByText(/database\.transaction\.close/)).toBeNull();
    expect(useTransactionCloseStore.getState().pending).toBeNull();
  });

  test("a quit prompt quits on confirm", () => {
    useTransactionCloseStore.getState().ask(["a"], true);
    render(<TransactionCloseConfirm />);
    fireEvent.click(screen.getByText("database.transaction.close.quit"));
    expect(h.quitApp).toHaveBeenCalled();
    expect(h.closeSessionTabs).not.toHaveBeenCalled();
  });

  test("a cancel that rolls back a transaction runs only once confirmed", () => {
    const proceed = vi.fn();
    useTransactionCloseStore.getState().askCancel({ count: 1, database: "shop", proceed });
    render(<TransactionCloseConfirm />);
    const message = screen.getByText(/database\.transaction\.cancel\.message/).textContent ?? "";
    expect(message).toContain("shop");
    fireEvent.click(screen.getByText("database.transaction.cancel.confirm"));
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(useTransactionCloseStore.getState().cancel).toBeNull();
  });

  test("declining the cancel leaves the query running", () => {
    const proceed = vi.fn();
    useTransactionCloseStore.getState().askCancel({ count: 1, database: "shop", proceed });
    render(<TransactionCloseConfirm />);
    fireEvent.click(screen.getByText("common.action.cancel"));
    expect(proceed).not.toHaveBeenCalled();
    expect(useTransactionCloseStore.getState().cancel).toBeNull();
  });
});
