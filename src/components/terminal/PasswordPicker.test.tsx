// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PasswordEntry } from "@/services/passwordPicker";

const h = vi.hoisted(() => ({ list: vi.fn(), insert: vi.fn(async (..._args: unknown[]) => false), focus: vi.fn(), identities: [] as never[] }));
vi.mock("@/services/passwordPicker", () => ({ listPasswords: h.list, insertPassword: h.insert }));
vi.mock("@/hooks/useTerminal", () => ({ focusSession: h.focus }));
vi.mock("@/hooks/useAllIdentities", () => ({ useAllIdentities: () => h.identities }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("react-i18next", () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t }), initReactI18next: { type: "3rdParty", init: () => {} } };
});

import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import PasswordPicker from "./PasswordPicker";

const session = (id: string, status = "connected") => ({ id, type: "ssh", status, connectionId: "c1", connectionName: id }) as never;

const entry = (ref: PasswordEntry["ref"], name: string, denied = false): PasswordEntry => ({ ref, name, username: "u", vaultId: undefined, denied });
const onClose = vi.fn();
const input = () => screen.getByRole("combobox");

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = () => {};
  useSessionStore.setState({ sessions: [session("s1"), session("s2")], activeSessionId: "s1" });
  useUIStore.setState({ activeNav: "terminal" });
  h.list.mockResolvedValue([entry({ kind: "sudo" }, "web-01"), entry({ kind: "identity", id: "i1" }, "Router"), entry({ kind: "identity", id: "i2" }, "Company", true)]);
});
afterEach(async () => {
  await act(async () => { fireEvent.keyUp(document.body, { key: "Enter" }); });
  cleanup();
});

async function open() {
  render(<PasswordPicker sessionId="s1" onClose={onClose} />);
  await screen.findByText("Router");
}

test("Enter inserts the first password with Enter", async () => {
  await open();
  expect(document.activeElement).toBe(input());
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(h.insert).toHaveBeenCalledWith("s1", { kind: "sudo" }, true);
  expect(onClose).toHaveBeenCalled();
});

test("the terminal gets the keyboard back only once the password was typed and Enter let go", async () => {
  onClose.mockImplementation(cleanup);
  const field = document.body.appendChild(document.createElement("input"));
  const cases = [
    { meanwhile: () => {}, focused: 1 },
    { meanwhile: () => useSessionStore.setState({ activeSessionId: "s2" }), focused: 0 },
    { meanwhile: () => field.focus(), focused: 0 },
  ];
  for (const { meanwhile, focused } of cases) {
    useSessionStore.setState({ activeSessionId: "s1" });
    field.blur();
    h.focus.mockClear();
    let typed!: (asking: boolean) => void;
    h.insert.mockReturnValueOnce(new Promise<boolean>((resolve) => { typed = resolve; }));
    await open();
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.keyUp(document.body, { key: "Shift" });
    meanwhile();
    await act(async () => typed(false));
    expect(h.focus).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyUp(document.body, { key: "Enter" }); });
    expect(h.focus).toHaveBeenCalledTimes(focused);
  }
  field.remove();
  onClose.mockReset();
});

test("while it asks first, a double Enter misses the terminal, which then gets the keyboard back", async () => {
  onClose.mockImplementation(cleanup);
  h.insert.mockResolvedValueOnce(true);
  await open();
  vi.useFakeTimers();
  fireEvent.keyDown(input(), { key: "Enter" });
  await act(async () => { fireEvent.keyUp(document.body, { key: "Enter" }); });
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(h.focus).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(h.focus).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
  onClose.mockReset();
});

test("a release the window never sees does not keep the keyboard from the terminal", async () => {
  onClose.mockImplementation(cleanup);
  for (const leave of [() => fireEvent.keyUp(document.body, { key: "Meta" }), () => fireEvent.blur(window)]) {
    h.focus.mockClear();
    await open();
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await act(async () => { leave(); });
    expect(h.focus).toHaveBeenCalledTimes(1);
  }
  onClose.mockReset();
});

test("a reload never moves the selection to another password", async () => {
  const reloadWith = async (view: ReturnType<typeof render>, entries: PasswordEntry[]) => {
    h.list.mockResolvedValue(entries);
    h.identities = [];
    await act(async () => view.rerender(<PasswordPicker sessionId="s1" onClose={onClose} />));
  };
  const router = entry({ kind: "identity", id: "i1" }, "Router");
  const view = render(<PasswordPicker sessionId="s1" onClose={onClose} />);
  await screen.findByText("Router");
  fireEvent.keyDown(input(), { key: "ArrowDown" });
  await reloadWith(view, [entry({ kind: "sudo" }, "web-01"), entry({ kind: "identity", id: "i0" }, "Added"), router]);
  expect(screen.getByRole("option", { selected: true }).textContent).toContain("Router");

  await reloadWith(view, [entry({ kind: "sudo" }, "web-01")]);
  expect(screen.queryByRole("option", { selected: true })).toBeNull();
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(h.insert).not.toHaveBeenCalled();
  fireEvent.keyDown(input(), { key: "ArrowDown" });
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(h.insert).toHaveBeenCalledWith("s1", { kind: "sudo" }, true);
});

test("Shift+Enter inserts the selected password alone", async () => {
  await open();
  fireEvent.keyDown(input(), { key: "ArrowDown" });
  fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
  expect(h.insert).toHaveBeenCalledWith("s1", { kind: "identity", id: "i1" }, false);
});

test("a denied password shows why and cannot be picked by key or click", async () => {
  await open();
  const row = screen.getByText("Company").closest("[role=option]")!;
  expect(row.textContent).toContain("terminal.passwordPicker.denied");
  fireEvent.click(row);
  fireEvent.keyDown(input(), { key: "ArrowUp" });
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(h.insert).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test("closes, without taking the focus back, once its terminal is out of sight or gone", async () => {
  for (const leave of [
    () => useSessionStore.setState({ activeSessionId: "s2" }),
    () => useSessionStore.setState({ sessions: [session("s1", "disconnected")] }),
    () => useUIStore.setState({ activeNav: "hosts" }),
  ]) {
    useSessionStore.setState({ sessions: [session("s1"), session("s2")], activeSessionId: "s1" });
    useUIStore.setState({ activeNav: "terminal" });
    onClose.mockClear();
    await open();
    expect(onClose).not.toHaveBeenCalled();
    act(leave);
    expect(onClose).toHaveBeenCalled();
    expect(h.focus).not.toHaveBeenCalled();
    cleanup();
  }
});

test("searching narrows the list", async () => {
  await open();
  fireEvent.change(input(), { target: { value: "rout" } });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(h.insert).toHaveBeenCalledWith("s1", { kind: "identity", id: "i1" }, true);
});

test("an unreadable vault is not shown as an empty one", async () => {
  h.list.mockRejectedValue(new Error("locked"));
  render(<PasswordPicker sessionId="s1" onClose={onClose} />);
  await screen.findByText("terminal.passwordPicker.unavailable");
});
