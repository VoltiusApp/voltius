import { describe, test, expect, vi, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined) }));
vi.mock("@/lib/invoke", () => ({ invoke }));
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

const retry = vi.fn();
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
  proxyCommandPrompt: { command: "ssh -W %h:%p bastion", retry },
} as const;

const ALLOW = "terminal.overlay.connectionError.allowProxyCommandAndRetry";

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  invoke.mockImplementation(async () => undefined);
});

describe("connection overlay proxy command", () => {
  test("names the refused command in its own block, allows exactly it, then retries", async () => {
    render(<ConnectionOverlay {...props} errorCode="proxy-command-not-trusted" />);

    expect(screen.getByTestId("refused-proxy-command").textContent).toBe("ssh -W %h:%p bastion");
    expect(screen.queryByText("terminal.overlay.connectionError.retry")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText(ALLOW)); });
    expect(invoke).toHaveBeenCalledWith("proxy_command_trust", { command: "ssh -W %h:%p bastion" });
    expect(retry).toHaveBeenCalledOnce();
    expect(props.onRetry).not.toHaveBeenCalled();
  });

  test("a failed save is shown, nothing retries, and the button works again", async () => {
    invoke.mockImplementation(async () => { throw new Error("disk full"); });
    render(<ConnectionOverlay {...props} errorCode="proxy-command-not-trusted" />);

    await act(async () => { fireEvent.click(screen.getByText(ALLOW)); });
    expect(screen.getByRole("alert").textContent).toBe("terminal.overlay.connectionError.allowProxyCommandFailed");
    expect(retry).not.toHaveBeenCalled();
    expect((screen.getByText(ALLOW) as HTMLButtonElement).disabled).toBe(false);
  });

  test("the button is disabled while the approval is being saved", async () => {
    let finish = () => {};
    invoke.mockImplementation(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    render(<ConnectionOverlay {...props} errorCode="proxy-command-not-trusted" />);

    await act(async () => { fireEvent.click(screen.getByText(ALLOW)); });
    expect((screen.getByText(ALLOW) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText(ALLOW));
    await act(async () => { finish(); });
    expect(invoke).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledOnce();
  });

  test("another failure never offers to allow a command", () => {
    render(<ConnectionOverlay {...props} errorCode="connection-refused" />);

    expect(screen.queryByTestId("refused-proxy-command")).toBeNull();
    expect(screen.queryByText(ALLOW)).toBeNull();
  });
});
