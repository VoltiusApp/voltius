// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k}:${o.count}`) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));

import { SshAgentGroup } from "./SshAgentGroup";

let refused: string | undefined;
beforeEach(() => {
  refused = undefined;
  h.invoke.mockImplementation(async (cmd) => {
    if (cmd === "ssh_agent_path") return "~/old.sock";
    if (cmd === "ssh_agent_set_path" && refused) throw new Error(refused);
    return cmd === "ssh_agent_keys" ? [{}, {}] : undefined;
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const field = () => screen.getByLabelText("settings.hosts.sshAgent.path") as HTMLInputElement;
const calls = (cmd: string) => h.invoke.mock.calls.filter(([c]) => c === cmd);
const edit = async (value: string) => {
  render(<SshAgentGroup />);
  await act(async () => {});
  fireEvent.change(field(), { target: { value } });
  await act(async () => { fireEvent.blur(field()); });
};

test("a new path is saved when the field is left, and tried at once", async () => {
  await edit("~/new.sock");
  expect(calls("ssh_agent_set_path")).toEqual([["ssh_agent_set_path", { path: "~/new.sock" }]]);
  expect(screen.getByRole("status").textContent).toBe("settings.hosts.sshAgent.reachable:2");
});

test("leaving the field unchanged saves nothing", async () => {
  await edit("~/old.sock");
  expect(calls("ssh_agent_set_path")).toEqual([]);
});

test("a refused path is named and the agent is not asked", async () => {
  refused = "not local";
  await edit("nonsense");
  expect(screen.getByRole("alert").textContent).toContain("not local");
  expect(calls("ssh_agent_keys")).toEqual([]);
});
