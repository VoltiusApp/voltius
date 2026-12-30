// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LoginScript } from "@/types";

vi.mock("@iconify/react", () => ({ Icon: () => null }));

import "@/i18n";
import LoginScriptsPanel, { type LoginScriptsProtocol } from "./LoginScriptsPanel";
import { MAX_LOGIN_SCRIPTS } from "@/services/loginScripts";

afterEach(cleanup);

function renderPanel(scripts: LoginScript[], protocol: LoginScriptsProtocol = "ssh") {
  const onChange = vi.fn();
  render(<LoginScriptsPanel protocol={protocol} scripts={scripts} onChange={onChange} onBack={() => {}} />);
  return onChange;
}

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
