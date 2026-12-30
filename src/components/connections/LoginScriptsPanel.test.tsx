// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LoginScript } from "@/types";

vi.mock("@iconify/react", () => ({ Icon: () => null }));

import "@/i18n";
import LoginScriptsPanel, { type LoginScriptsProtocol } from "./LoginScriptsPanel";
import { MAX_LOGIN_SCRIPTS } from "@/services/loginScripts";

afterEach(cleanup);

const onSecret = vi.fn();

function renderPanel(scripts: LoginScript[], protocol: LoginScriptsProtocol = "ssh", over: Partial<Parameters<typeof LoginScriptsPanel>[0]> = {}) {
  const onChange = vi.fn();
  onSecret.mockClear();
  render(
    <LoginScriptsPanel
      protocol={protocol}
      scripts={scripts}
      onChange={onChange}
      secrets={new Map([["1", "enable-pw"]])}
      onSecret={onSecret}
      secretsReady
      onBack={() => {}}
      {...over}
    />,
  );
  return onChange;
}

const pick = (label: string) => {
  fireEvent.click(screen.getByLabelText("What to type"));
  fireEvent.click(screen.getByText(label));
};
const secretRow: LoginScript = { id: "1", expect: "assword:", send: "", source: "secret" };

test("a row can send the saved password instead of text", () => {
  const onChange = renderPanel([{ id: "1", expect: "assword:", send: "typed" }]);
  pick("Saved password");
  expect(onChange).toHaveBeenCalledWith([{ id: "1", expect: "assword:", send: "", source: "password" }]);
  expect(onSecret).not.toHaveBeenCalled();
});

test("a password typed as text moves into the secret", () => {
  const onChange = renderPanel([{ id: "1", expect: "assword:", send: "typed" }]);
  pick("Secret");
  expect(onSecret).toHaveBeenCalledWith("1", "typed");
  expect(onChange).toHaveBeenCalledWith([secretRow]);
});

test("a secret is masked and edited apart from the rows", () => {
  const onChange = renderPanel([secretRow]);
  const input = screen.getByDisplayValue("enable-pw") as HTMLInputElement;
  expect(input.type).toBe("password");
  fireEvent.change(input, { target: { value: "new" } });
  expect(onSecret).toHaveBeenCalledWith("1", "new");
  expect(onChange).not.toHaveBeenCalled();
});

test("a team host shows why its secret can't be set", () => {
  renderPanel([secretRow], "ssh", { secretsReady: false, secretsNote: "secretTeam" });
  expect(screen.queryByDisplayValue("enable-pw")).toBeNull();
  expect(screen.getByText(/stay in personal vaults/)).toBeTruthy();
});

test("a serial host has no saved login to offer", () => {
  renderPanel([{ id: "1", expect: "", send: "" }], "serial");
  fireEvent.click(screen.getByLabelText("What to type"));
  expect(screen.getByText("Secret")).toBeTruthy();
  expect(screen.queryByText("Saved password")).toBeNull();
});

test("a password without a text to wait for is flagged", () => {
  renderPanel([{ ...secretRow, expect: "" }]);
  expect(screen.getByText(/needs a text to wait for/)).toBeTruthy();
});

test("adds an empty row", () => {
  const onChange = renderPanel([]);
  fireEvent.click(screen.getByText("Add answer"));
  expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ expect: "", send: "" })]);
});

test("edits each field of a row", () => {
  const onChange = renderPanel([{ id: "1", expect: "", send: "" }]);
  const expectInput = screen.getByLabelText("Wait for");
  const sendInput = screen.getByLabelText("Then type");
  fireEvent.change(expectInput, { target: { value: "login:" } });
  expect(onChange).toHaveBeenLastCalledWith([{ id: "1", expect: "login:", send: "" }]);
  fireEvent.change(sendInput, { target: { value: "uptime" } });
  expect(onChange).toHaveBeenLastCalledWith([{ id: "1", expect: "", send: "uptime" }]);
});

test("flags an invalid regex", () => {
  renderPanel([{ id: "1", expect: "[", send: "" }]);
  expect(screen.getByText("Invalid regular expression")).toBeTruthy();
});

test("disables adding beyond the row limit", () => {
  renderPanel(Array.from({ length: MAX_LOGIN_SCRIPTS }, (_, i) => ({ id: `r${i}`, expect: "", send: "x" })));
  expect(screen.getByText("Add answer").closest("button")?.disabled).toBe(true);
});

test("on a Telnet host the panel says that the saved login is no longer sent", () => {
  renderPanel([], "telnet");
  expect(screen.getByText(/stops sending the saved user name and password/)).toBeTruthy();
});

test("removes a row", () => {
  const onChange = renderPanel([{ id: "1", expect: "", send: "uptime" }]);
  fireEvent.click(screen.getByLabelText("Remove answer"));
  expect(onChange).toHaveBeenCalledWith([]);
});
