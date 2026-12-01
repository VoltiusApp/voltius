// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  mobile: false,
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/utils/platform", async () => ({
  ...(await vi.importActual<typeof import("@/utils/platform")>("@/utils/platform")),
  useIsMobile: () => h.mobile,
}));

import { ProxyCommandTrustGroup } from "./ProxyCommandTrustGroup";

beforeEach(() => {
  h.mobile = false;
  h.invoke.mockImplementation(async (cmd) => (cmd === "proxy_command_trusted" ? ["nc %h %p", "ssh -W %h:%p b"] : undefined));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("lists the allowed commands and revokes exactly the one picked", async () => {
  render(<ProxyCommandTrustGroup />);
  await act(async () => {});
  expect(screen.getByText("nc %h %p")).toBeTruthy();

  await act(async () => { fireEvent.click(screen.getAllByText("settings.hosts.proxyCommands.revoke")[0]); });
  expect(h.invoke).toHaveBeenCalledWith("proxy_command_revoke", { command: "nc %h %p" });
  expect(screen.queryByText("nc %h %p")).toBeNull();
  expect(screen.getByText("ssh -W %h:%p b")).toBeTruthy();
});

test("a failed revoke keeps the command and says so on its row", async () => {
  h.invoke.mockImplementation(async (cmd) => {
    if (cmd === "proxy_command_revoke") throw new Error("read-only");
    return ["nc %h %p"];
  });
  render(<ProxyCommandTrustGroup />);
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByText("settings.hosts.proxyCommands.revoke")); });
  expect(screen.getByText("nc %h %p")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("settings.hosts.proxyCommands.revokeFailed");
});

test("with nothing allowed the group stays, saying so", async () => {
  h.invoke.mockImplementation(async () => []);
  render(<ProxyCommandTrustGroup />);
  await act(async () => {});
  expect(screen.getByText("settings.hosts.proxyCommands.title")).toBeTruthy();
  expect(screen.getByText("settings.hosts.proxyCommands.empty")).toBeTruthy();
  expect(screen.queryByText("settings.hosts.proxyCommands.revoke")).toBeNull();
});

test("on a phone the list is greyed out with the reason", async () => {
  h.mobile = true;
  render(<ProxyCommandTrustGroup />);
  await act(async () => {});
  expect((screen.getByText("settings.hosts.proxyCommands.revoke") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText("settings.hosts.proxyCommands.desktopOnly").length).toBeGreaterThan(0);
  expect(h.invoke).not.toHaveBeenCalled();
});
