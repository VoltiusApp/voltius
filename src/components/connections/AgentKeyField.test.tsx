// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  mobile: false,
  t: (k: string) => k,
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: h.t }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/utils/platform", async () => ({
  ...(await vi.importActual<typeof import("@/utils/platform")>("@/utils/platform")),
  useIsMobile: () => h.mobile,
}));

import { AgentKeyField } from "./AgentKeyField";

const LAPTOP = { public_key: "ssh-ed25519 AAAAlaptop", comment: "me@laptop", fingerprint: "SHA256:aaa" };
const TOKEN = { public_key: "sk-ssh-ed25519@openssh.com AAAAtoken", comment: "", fingerprint: "SHA256:bbb" };

beforeEach(() => {
  h.mobile = false;
  h.invoke.mockResolvedValue([LAPTOP, TOKEN]);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const show = async (value: { key?: string }) => {
  const onChange = vi.fn();
  render(<AgentKeyField value={value} onChange={onChange} />);
  await act(async () => {});
  return onChange;
};
const trigger = () => screen.getByRole("button", { name: "connections.sshAgent.option" });

test("offers the agent's keys, one without a comment by its fingerprint", async () => {
  const onChange = await show({});
  fireEvent.click(trigger());
  fireEvent.click(screen.getByText("SHA256:bbb"));
  expect(onChange).toHaveBeenCalledWith({ key: TOKEN.public_key });
});

test("any key leaves nothing stored", async () => {
  const onChange = await show({ key: LAPTOP.public_key });
  expect(trigger().textContent).toContain("me@laptop");
  fireEvent.click(trigger());
  fireEvent.click(screen.getByText("connections.sshAgent.anyKey"));
  expect(onChange).toHaveBeenCalledWith({});
});

test("a key the agent lacks stays chosen and says so", async () => {
  const onChange = await show({ key: "ssh-ed25519 AAAAelsewhere" });
  expect(trigger().textContent).toContain("AAAAelsewhere".slice(-12));
  expect(trigger().title).toBe("connections.sshAgent.notHeld");
  expect(onChange).not.toHaveBeenCalled();
});

test("an agent out of reach is named, and reloading tries again", async () => {
  h.invoke.mockRejectedValueOnce(new Error("no agent"));
  await show({ key: LAPTOP.public_key });
  expect(screen.getByRole("alert").textContent).toContain("no agent");
  expect(trigger().title).toBe("");
  await act(async () => { fireEvent.click(screen.getByText("connections.sshAgent.reload")); });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(trigger().textContent).toContain("me@laptop");
});

test("a phone asks no agent", async () => {
  h.mobile = true;
  await show({});
  expect(h.invoke).not.toHaveBeenCalled();
  expect(screen.getByText("connections.sshAgent.desktopOnly")).toBeTruthy();
});
