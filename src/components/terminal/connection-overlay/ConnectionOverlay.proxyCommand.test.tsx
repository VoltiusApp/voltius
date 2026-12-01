import { describe, test, expect, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("./hooks", () => ({
  useConnectionSteps: () => ({ steps: [], visible: true }),
  useHostKeyConflict: () => ({ conflict: null, resolving: false, resolveConflict: vi.fn() }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import ConnectionOverlay from "./ConnectionOverlay";

const allow = vi.fn();
const props = {
  sessionId: "s1",
  name: "db",
  icon: "lucide:monitor",
  steps: [],
  stepEventName: "ssh-step-s1",
  status: "error",
  errorMessage: "translated",
  onRetry: vi.fn(),
  onDismiss: vi.fn(),
  proxyCommandPrompt: { command: "ssh -W %h:%p bastion", allow },
} as const;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("connection overlay proxy command", () => {
  test("names the refused command in its own block and allows exactly it", () => {
    render(<ConnectionOverlay {...props} errorCode="proxy-command-not-trusted" />);

    expect(screen.getByTestId("refused-proxy-command").textContent).toBe("ssh -W %h:%p bastion");
    expect(screen.queryByText("terminal.overlay.connectionError.retry")).toBeNull();
    fireEvent.click(screen.getByText("terminal.overlay.connectionError.allowProxyCommandAndRetry"));
    expect(allow).toHaveBeenCalledOnce();
    expect(props.onRetry).not.toHaveBeenCalled();
  });

  test("another failure never offers to allow a command", () => {
    render(<ConnectionOverlay {...props} errorCode="connection-refused" />);

    expect(screen.queryByTestId("refused-proxy-command")).toBeNull();
    expect(screen.queryByText("terminal.overlay.connectionError.allowProxyCommandAndRetry")).toBeNull();
  });
});
