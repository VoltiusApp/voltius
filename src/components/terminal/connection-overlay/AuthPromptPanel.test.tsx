import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SECURITY_KEY_FILE, opensshKeyFile } from "@/components/keychain/__fixtures__/opensshKeyFile";
import { AuthPromptPanel } from "./AuthPromptPanel";
import { UsernamePromptPanel } from "./UsernamePromptPanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

afterEach(cleanup);

test("the sign-in prompt takes no security key file, not by Enter either", () => {
  const onSubmit = vi.fn();
  render(<AuthPromptPanel initialMode="key" onSubmit={onSubmit} />);
  const field = screen.getByPlaceholderText(/BEGIN OPENSSH PRIVATE KEY/);
  const connect = () => screen.getByText("terminal.overlay.connectAndSave").closest("button")!;

  fireEvent.change(field, { target: { value: SECURITY_KEY_FILE } });
  expect(screen.getByText("errors.ssh-security-key-unsupported")).toBeTruthy();
  expect(connect().disabled).toBe(true);
  fireEvent.keyDown(document.body, { key: "Enter" });
  expect(onSubmit).not.toHaveBeenCalled();

  fireEvent.change(field, { target: { value: opensshKeyFile("ssh-ed25519") } });
  expect(connect().disabled).toBe(false);
  fireEvent.keyDown(document.body, { key: "Enter" });
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

test.each([
  ["sign-in", (props: { onSubmit: () => void; onCancel: () => void }) => <AuthPromptPanel initialMode="password" {...props} />],
  ["user name", (props: { onSubmit: () => void; onCancel: () => void }) => <UsernamePromptPanel {...props} />],
])("Enter on Cancel in the %s prompt cancels and submits nothing", async (_name, panel) => {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const { container } = render(panel({ onSubmit, onCancel }));
  await userEvent.type(container.querySelector("input")!, "secret");
  screen.getByText("common.action.cancel").closest("button")!.focus();
  await userEvent.keyboard("{Enter}");
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onSubmit).not.toHaveBeenCalled();
});

test("Enter still connects after a click on the eye", async () => {
  const onSubmit = vi.fn();
  const { container } = render(<AuthPromptPanel initialMode="password" onSubmit={onSubmit} />);
  await userEvent.type(container.querySelector("input")!, "secret");
  const eye = container.querySelector<HTMLElement>('button[tabindex="-1"]')!;
  await userEvent.click(eye);
  await userEvent.keyboard("{Enter}");
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(eye.getAttribute("aria-pressed")).toBe("true");
});
