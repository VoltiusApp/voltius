import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import NavigationRail from "./NavigationRail";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useSessionStore } from "@/stores/sessionStore";

beforeEach(() => useMobileNavStore.setState({ tab: "hosts", stack: [], sheet: null }));
afterEach(() => {
  cleanup();
  useSessionStore.setState({ sessions: [] });
});

test("rail_lists_every_tab", () => {
  render(<NavigationRail />);
  const ids = [...document.querySelectorAll("[data-mobile-rail] [data-mobile-tab]")].map((el) => el.getAttribute("data-mobile-tab"));
  expect(ids).toEqual(["hosts", "terminal", "snippets", "sftp", "more"]);
});

test("the_active_tab_is_marked", () => {
  useMobileNavStore.setState({ tab: "snippets" });
  render(<NavigationRail />);
  const active = screen.getByText("common.entity.snippets").closest("button")!;
  expect(active.getAttribute("data-active")).toBe("true");
  expect(active.getAttribute("aria-current")).toBe("page");
  expect(document.querySelectorAll("[data-mobile-rail] [data-active=true]").length).toBe(1);
});

test("a_tap_switches_tab", () => {
  render(<NavigationRail />);
  fireEvent.click(screen.getByText("mobile.tabBar.terminal"));
  expect(useMobileNavStore.getState().tab).toBe("terminal");
});

test("terminal_tab_carries_the_session_count", () => {
  useSessionStore.setState({ sessions: [{ id: "s1", type: "ssh" }, { id: "s2", type: "ssh" }] as never });
  render(<NavigationRail />);
  expect(screen.getByText("2")).toBeTruthy();
});
