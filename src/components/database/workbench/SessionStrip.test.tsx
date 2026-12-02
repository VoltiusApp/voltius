// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@/i18n";
import { SessionStrip } from "./SessionStrip";

afterEach(cleanup);

function setup(libraryShown: boolean) {
  const onShowLibrary = vi.fn();
  render(<SessionStrip libraryShown={libraryShown} onShowLibrary={onShowLibrary} />);
  return onShowLibrary;
}

test("lists no session tabs: open sessions live in the app title bar", () => {
  setup(false);
  expect(screen.queryAllByRole("tab")).toHaveLength(0);
});

test("the connections button is pressed while the library is shown", () => {
  setup(true);
  expect(screen.getByRole("button", { name: "Connections" }).getAttribute("aria-pressed")).toBe("true");
  cleanup();
  setup(false);
  expect(screen.getByRole("button", { name: "Connections" }).getAttribute("aria-pressed")).toBe("false");
});

test("the connections and open buttons lead to the connection library", () => {
  const onShowLibrary = setup(false);
  fireEvent.click(screen.getByRole("button", { name: "Connections" }));
  fireEvent.click(screen.getByRole("button", { name: "Open another connection" }));
  expect(onShowLibrary).toHaveBeenCalledTimes(2);
});
