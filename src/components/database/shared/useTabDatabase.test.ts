// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { renderHook } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { activeTab, useDatabaseStore, type DbQueryTab } from "@/stores/databaseStore";
import { useTabDatabase } from "./useTabDatabase";

const ID = "s1";
const session = () => useDatabaseStore.getState().sessions[ID];
const patch = (names: string[], tab: Partial<DbQueryTab> = {}) => useDatabaseStore.setState((s) => {
  const cur = s.sessions[ID];
  const next = { ...cur, databases: { default: "shop", names, complete: true }, tabs: cur.tabs.map((t) => ({ ...t, ...tab })) };
  return { sessions: { ...s.sessions, [ID]: next } };
});
const picker = () => renderHook(() => useTabDatabase(ID, session())).result.current;

beforeEach(() => {
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("the host's own database first, keyed by dbKey, and picking sets the tab's", () => {
  patch(["shop", "a"]);
  const p = picker();
  expect(p.options).toEqual([
    { value: "", label: "shop", disabled: false },
    { value: "a", label: "a", disabled: false },
  ]);
  expect(p.value).toBe("");
  expect(p.locked).toBeNull();
  expect(p.pick("a")).toBe(true);
  expect(activeTab(session()).database).toBe("a");
});

test("a database gone from the listing stays as an unavailable choice, and says why", () => {
  patch(["shop", "a"], { database: "gone" });
  const p = picker();
  const options = p.options ?? [];
  expect(options[options.length - 1]).toEqual({ value: "gone", label: "gone", sublabel: "database.workspace.toolbar.unavailable", disabled: true });
  expect(p.unavailable).toBe("database.workspace.toolbar.databaseGone:gone");
});

test("the tab's schema error is why its database is unavailable", () => {
  patch(["shop", "a"], { database: "a" });
  expect(picker().unavailable).toBeNull();
  useDatabaseStore.setState((s) => ({
    sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: { a: { tree: null, loading: false, error: new Error("permission denied") } } } },
  }));
  expect(picker().unavailable).toBe("permission denied");
});

test("locked while the tab runs", () => {
  patch(["shop", "a"], { runStartedAt: 1 });
  const p = picker();
  expect(p.locked).toBe("database.workspace.toolbar.databaseLocked.running");
  expect(p.pick("a")).toBe(false);
});

test("none on a single-database host", () => {
  patch(["shop"]);
  expect(picker().options).toBeNull();
});
