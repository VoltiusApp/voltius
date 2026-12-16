// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Pills } from "./Pills";

vi.mock("@iconify/react", () => ({ Icon: () => null }));

const observers: { observed: Element[]; callback: () => void }[] = [];
vi.stubGlobal("ResizeObserver", class {
  observed: Element[] = [];
  callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    observers.push(this);
  }
  observe(element: Element) { this.observed.push(element); }
  disconnect() {}
});

afterEach(() => {
  cleanup();
  observers.length = 0;
});

const options = [
  { value: "data", label: "Data", icon: "lucide:rows-3" },
  { value: "ddl", label: "DDL", icon: "lucide:code" },
  { value: "relations", label: "Relations", icon: "lucide:waypoints" },
];

test("the highlight follows the active pill when the pills move inside a container that keeps its size", () => {
  const { container } = render(<Pills labelled value="relations" onChange={() => {}} options={options} />);
  const buttons = screen.getAllByRole("button");
  const observer = observers[observers.length - 1];
  for (const button of buttons) expect(observer.observed).toContain(button);
  Object.defineProperties(buttons[2], { offsetLeft: { value: 120, configurable: true }, offsetWidth: { value: 90, configurable: true } });
  act(() => observer.callback());
  const indicator = container.querySelector<HTMLElement>(".absolute")!;
  expect(indicator.style.left).toBe("120px");
  expect(indicator.style.width).toBe("90px");
});

test("the group exposes which pill is selected and names icon-only pills", () => {
  render(<Pills value="ddl" onChange={() => {}} options={options} />);
  expect(screen.getByRole("group")).toBeTruthy();
  expect(screen.getByRole("button", { name: "DDL" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Data" }).getAttribute("aria-pressed")).toBe("false");
});
