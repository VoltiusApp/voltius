import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import ThemeCreator from "./ThemeCreator";
import { useUIStore } from "@/stores/uiStore";
import { createWindowScope, disposeWindowScope, WorkspaceWindowContext, type WindowScope } from "@/stores/workspaceWindowScope";

vi.mock("@/utils/systemFonts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/systemFonts")>()),
  useSystemFonts: () => [],
}));

let frame: HTMLIFrameElement;
let scope: WindowScope;

beforeEach(() => {
  frame = document.body.appendChild(document.createElement("iframe"));
  scope = createWindowScope("theme-window", frame.contentDocument!);
  useUIStore.getState().closeThemeCreator();
  useUIStore.forWindow(scope).getState().openThemeCreator();
  render(createElement(ThemeCreator), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(WorkspaceWindowContext.Provider, { value: scope }, children),
  });
});

afterEach(() => {
  cleanup();
  disposeWindowScope(scope.id);
  frame.remove();
});

const press = (target: EventTarget, init: KeyboardEventInit) =>
  act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });

test("Escape in the theme creator's own window closes it there", () => {
  press(window, { key: "Escape" });
  expect(useUIStore.forWindow(scope).getState().themeCreatorOpen).toBe(true);
  press(frame.contentWindow!, { key: "Escape" });
  expect(useUIStore.forWindow(scope).getState().themeCreatorOpen).toBe(false);
});

test("pick mode watches the theme creator's own window", () => {
  const doc = frame.contentDocument!;
  fireEvent.click(screen.getByTitle(/^(Pick element|themeCreator\.header\.pickTooltip)/));
  expect(doc.body.style.cursor).toBe("crosshair");
  expect(document.body.style.cursor).toBe("");
  press(document, { key: "Escape" });
  expect(doc.body.style.cursor).toBe("crosshair");
  press(doc, { key: "Escape" });
  expect(doc.body.style.cursor).toBe("");
  expect(useUIStore.forWindow(scope).getState().themeCreatorOpen).toBe(true);
});
