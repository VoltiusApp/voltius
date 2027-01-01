import { beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import ConnectionOverlay from "./ConnectionOverlay";
import { getDatabaseSteps } from "./constants";

const props = {
  sessionId: "s1",
  name: "srv",
  icon: "lucide:monitor",
  steps: getDatabaseSteps(false),
  stepEventName: "ssh-step-s1",
  onRetry: vi.fn(),
  onDismiss: vi.fn(),
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test.each(["overlay", "banner"] as const)("a session the user disconnected is not shown as a failure (%s)", (variant) => {
  const { container } = render(<ConnectionOverlay {...props} variant={variant} status="disconnected" />);
  expect(screen.getByText("desktop.disconnected")).toBeTruthy();
  expect(container.textContent).not.toContain("terminal.overlay.connectionError");
  for (const step of props.steps.filter((x) => !x.lazy)) expect(container.textContent).not.toContain(step.label);

  fireEvent.click(screen.getByText("panes.header.reconnect"));
  expect(props.onRetry).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("terminal.overlay.reconnectBanner.closeTab"));
  expect(props.onDismiss).toHaveBeenCalledTimes(1);
});

test("a real failure still shows the error and its steps", () => {
  const { container } = render(<ConnectionOverlay {...props} status="error" errorMessage="refused" />);
  expect(container.textContent).toContain("terminal.overlay.connectionError.title");
  expect(container.textContent).toContain("refused");
  expect(container.textContent).toContain(props.steps.find((step) => !step.lazy)?.label);
});
