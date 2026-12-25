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
const command = JSON.stringify({ shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach" });
const props = {
  sessionId: "s1",
  name: "tmux first",
  icon: "lucide:terminal",
  steps: [],
  stepEventName: "local-step-s1",
  status: "error",
  errorMessage: "translated",
  onRetry: vi.fn(),
  onDismiss: vi.fn(),
  localHostPrompt: { command, retry },
} as const;

const ALLOW = "terminal.overlay.connectionError.allowLocalHostAndRetry";

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  invoke.mockImplementation(async () => undefined);
});

describe("connection overlay local host trust", () => {
  test("shows every setting, allows exactly the refused key, then retries", async () => {
    render(<ConnectionOverlay {...props} errorCode="local-host-not-trusted" />);

    expect(screen.getByTestId("refused-local-host").textContent).toContain("tmux attach");
    expect(screen.getByText("terminal.overlay.connectionError.localHostTitle")).toBeTruthy();
    expect(screen.queryByText("terminal.overlay.connectionError.title")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText(ALLOW)); });
    expect(invoke).toHaveBeenCalledWith("local_host_trust", { command: props.localHostPrompt.command });
    expect(retry).toHaveBeenCalledOnce();
    expect(props.onRetry).not.toHaveBeenCalled();
  });

  test("a failed save is shown and retries nothing", async () => {
    invoke.mockImplementation(async () => { throw new Error("disk full"); });
    render(<ConnectionOverlay {...props} errorCode="local-host-not-trusted" />);

    await act(async () => { fireEvent.click(screen.getByText(ALLOW)); });
    expect(screen.getByRole("alert").textContent).toBe("terminal.overlay.connectionError.allowLocalHostFailed");
    expect(retry).not.toHaveBeenCalled();
  });

  test("another failure never offers to allow a local host", () => {
    render(<ConnectionOverlay {...props} errorCode="connection-refused" />);
    expect(screen.getByText("terminal.overlay.connectionError.title")).toBeTruthy();
    expect(screen.queryByTestId("refused-local-host")).toBeNull();
    expect(screen.queryByText(ALLOW)).toBeNull();
  });
});
