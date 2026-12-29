// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { revealTerminal } from "./revealTerminal";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useUIStore } from "@/stores/uiStore";

function pinWidth(value: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value });
}

beforeEach(() => {
  useUIStore.setState({ uiScale: 1 });
  pinWidth(390);
});

test("a_phone_switches_to_the_terminal_tab", () => {
  useMobileNavStore.setState({ tab: "hosts" });
  revealTerminal();
  expect(useMobileNavStore.getState().tab).toBe("terminal");
});

test("the_wide_split_keeps_the_hosts_list", () => {
  pinWidth(1032);
  useMobileNavStore.setState({ tab: "hosts" });
  revealTerminal();
  expect(useMobileNavStore.getState().tab).toBe("hosts");
});

test("the_wide_split_keeps_the_snippets_list", () => {
  pinWidth(1032);
  useMobileNavStore.setState({ tab: "snippets" });
  revealTerminal();
  expect(useMobileNavStore.getState().tab).toBe("snippets");
});

test("a_tab_without_a_split_still_switches", () => {
  pinWidth(1032);
  useMobileNavStore.setState({ tab: "more" });
  revealTerminal();
  expect(useMobileNavStore.getState().tab).toBe("terminal");
});

test("a_medium_window_is_not_a_split", () => {
  pinWidth(700);
  useMobileNavStore.setState({ tab: "hosts" });
  revealTerminal();
  expect(useMobileNavStore.getState().tab).toBe("terminal");
});
