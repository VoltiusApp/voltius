// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${Object.values(o).join(",")}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const explain = vi.hoisted(() => vi.fn());
vi.mock("@/services/greyedReason", () => ({ explainGreyed: explain }));
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({
  default: ({ title, children }: { title?: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));

import { useDatabaseStore, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { TransactionBar, TransactionModeChip } from "./MobileTransaction";

const ID = "s1";
const { setManualCommit, endTransaction } = useDatabaseStore.getState();

const setSession = (patch: Partial<DbSessionState>, tab: Partial<DbQueryTab> = {}) => useDatabaseStore.setState((s) => {
  const cur = s.sessions[ID];
  return { sessions: { ...s.sessions, [ID]: { ...cur, ...patch, tabs: cur.tabs.map((t) => ({ ...t, ...tab })) } } };
});
const props = () => ({ sessionId: ID, session: useDatabaseStore.getState().sessions[ID], connected: true });
const showChip = (readOnly = false) => render(<TransactionModeChip {...props()} readOnly={readOnly} />);
const showBar = () => render(<TransactionBar {...props()} />);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tx = (statements: number, failed = false) => ({ statements, failed });
const openTransaction = { manualCommit: true, transactions: { "": tx(3) } };

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  useDatabaseStore.setState({ sessions: {}, setManualCommit, endTransaction });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("the icon chip names the commit mode and picking Manual commit switches it", () => {
  const spy = vi.fn();
  useDatabaseStore.setState({ setManualCommit: spy });
  showChip();
  const chip = button("database.transaction.mode.auto");
  expect(chip.textContent).toBe("");
  expect(chip.getAttribute("title")).toBe("database.transaction.mode.autoHint");
  fireEvent.click(chip);
  const sheet = within(screen.getByRole("dialog", { name: "database.transaction.mode.label" }));
  sheet.getByText("database.transaction.mode.manualHint");
  fireEvent.click(sheet.getByRole("button", { name: /^database\.transaction\.mode\.manual/ }));
  expect(spy).toHaveBeenCalledWith(ID, true);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("on a read-only host the chip explains why and opens no sheet", () => {
  showChip(true);
  const chip = button("database.transaction.mode.auto");
  expect(chip.getAttribute("aria-disabled")).toBe("true");
  expect(chip.getAttribute("title")).toBe("database.transaction.lock.readOnly");
  fireEvent.click(chip);
  expect(explain).toHaveBeenCalledWith("database.transaction.lock.readOnly");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("no bar without an open transaction", () => {
  const { container } = showBar();
  expect(container.innerHTML).toBe("");
});

test("an open transaction shows its statements, Rollback then Commit, and Commit ends it", () => {
  const spy = vi.fn(async () => {});
  useDatabaseStore.setState({ endTransaction: spy });
  setSession(openTransaction);
  showBar();
  expect(screen.getByRole("status").textContent).toBe("database.transaction.open:3");
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["database.transaction.rollback", "database.transaction.commit"]);
  fireEvent.click(button("database.transaction.commit"));
  expect(spy).toHaveBeenCalledWith(ID, true);
  expect(explain).not.toHaveBeenCalled();
});

test("a transaction open only on another database shows there, with nothing to commit here", () => {
  setSession({ manualCommit: true, transactions: { analytics: tx(2) } });
  showBar();
  expect(screen.getByRole("status").textContent).toBe("database.transaction.others:1");
  expect(screen.queryAllByRole("button")).toEqual([]);
});

test("the active database's transaction and the others share the status", () => {
  setSession({ manualCommit: true, transactions: { "": tx(3), analytics: tx(2), logs: tx(1) } });
  showBar();
  expect(screen.getByRole("status").textContent).toBe("database.transaction.open:3 · database.transaction.others:2");
  button("database.transaction.commit");
});

test("while a tab runs, Commit reports the busy reason instead", () => {
  const spy = vi.fn(async () => {});
  useDatabaseStore.setState({ endTransaction: spy });
  setSession(openTransaction, { runStartedAt: 1, runOwner: "user", runKind: "query" });
  showBar();
  const commit = button("database.transaction.commit");
  expect(commit.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(commit);
  expect(explain).toHaveBeenCalledWith("database.transaction.lock.busy");
  expect(spy).not.toHaveBeenCalled();
});

test("while committing, the bar says so and both buttons stay locked", () => {
  setSession({ ...openTransaction, ending: "commit" });
  showBar();
  expect(screen.getByRole("status").textContent).toBe("database.activity.committing");
  for (const b of screen.getAllByRole("button")) expect(b.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
});

test("a failed transaction says so, and Commit reports why it can only roll back", () => {
  const spy = vi.fn(async () => {});
  useDatabaseStore.setState({ endTransaction: spy });
  setSession({ manualCommit: true, transactions: { "": tx(1, true), logs: tx(1) } });
  showBar();
  expect(screen.getByRole("status").textContent).toBe("database.transaction.failed · database.transaction.others:1");
  expect(screen.getByText("database.transaction.others:1").getAttribute("title")).toBe("logs");
  fireEvent.click(button("database.transaction.commit"));
  expect(explain).toHaveBeenCalledWith("database.transaction.lock.failed");
  expect(spy).not.toHaveBeenCalled();
  fireEvent.click(button("database.transaction.rollback"));
  expect(spy).toHaveBeenCalledWith(ID, false);
});
