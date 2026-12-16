// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ConnectionSteps } from "./ConnectionSteps";
import type { Step } from "./types";

afterEach(cleanup);

const steps: Step[] = [
  { id: "tcp", label: "TCP connection", status: "done" },
  { id: "authenticating", label: "Authenticating", status: "active", detail: "as root" },
  { id: "shell", label: "Opening shell", status: "pending" },
] as Step[];

test("an auth prompt is not squeezed into the step rows' box", () => {
  render(<ConnectionSteps steps={steps} authPrompt={<div data-testid="prompt">device code</div>} />);
  const prompt = screen.getByTestId("prompt");
  // The rows are a centred box that sizes to its text; the prompt sits next to them, not inside.
  expect(prompt.closest(".w-fit")).toBeNull();
  expect(screen.getByText("Authenticating").closest(".w-fit")).not.toBeNull();
});

test("the prompt follows the authenticating step only", () => {
  render(<ConnectionSteps steps={steps} authPrompt={<div data-testid="prompt" />} />);
  expect(screen.getAllByTestId("prompt")).toHaveLength(1);
  expect(screen.getByText("Opening shell")).toBeTruthy();
});
