// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ConnectionSteps } from "./ConnectionSteps";
import type { Step } from "./types";

afterEach(cleanup);

const steps: Step[] = [
  { id: "tcp", label: "TCP connection", status: "done" },
  { id: "authenticating", label: "Host wird aufgeweckt (Wake-on-LAN)", status: "active", detail: "as root" },
  { id: "shell", label: "Opening shell", status: "pending" },
] as Step[];

const row = (label: string) => screen.getByText(label).closest("[class*='col-start-2']") as HTMLElement;

test("every step sits in the same column, so the icons line up whatever the label widths", () => {
  render(<ConnectionSteps steps={steps} />);
  const rows = steps.map((s) => row(s.label));
  for (const r of rows) {
    expect(r).not.toBeNull();
    expect(r.parentElement).toBe(rows[0].parentElement);
  }
  const grid = rows[0].parentElement!;
  // The 12rem floor sits on the middle track (where 100% is the container), the cap on the rows.
  expect(grid.className).toContain("grid-cols-[1fr_minmax(min(12rem,100%),max-content)_1fr]");
  for (const r of rows) expect(r.className).toContain("max-w-[22rem]");
});

test("an auth prompt spans the full width, outside the step column", () => {
  render(<ConnectionSteps steps={steps} authPrompt={<div data-testid="prompt">device code</div>} />);
  const wrapper = screen.getByTestId("prompt").parentElement!;
  expect(wrapper.className).toContain("col-span-full");
  expect(wrapper.className).not.toContain("col-start-2");
  // It follows the authenticating row.
  expect(wrapper.previousElementSibling).toBe(row("Host wird aufgeweckt (Wake-on-LAN)"));
});

test("no prompt, no wrapper; and only one prompt is rendered", () => {
  const { container, rerender } = render(<ConnectionSteps steps={steps} />);
  expect(container.querySelector(".col-span-full")).toBeNull();
  rerender(<ConnectionSteps steps={steps} authPrompt={<div data-testid="prompt" />} />);
  expect(screen.getAllByTestId("prompt")).toHaveLength(1);
});

test("rows never position themselves: the shared column does the centring", () => {
  // The regression this guards against is a row that centres itself (its own box, its own offset), which makes
  // the icons drift apart. The test can only look at classes: the real alignment needs a browser to measure.
  render(<ConnectionSteps steps={steps} />);
  for (const s of steps) {
    const r = row(s.label);
    for (const cls of ["w-fit", "mx-auto", "justify-self-center", "justify-self-end", "ml-auto", "mr-auto"]) {
      expect(r.className.split(/\s+/), `${s.label} must not carry ${cls}`).not.toContain(cls);
    }
  }
});
