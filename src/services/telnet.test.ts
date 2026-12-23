import { test, expect, vi, beforeEach } from "vitest";
import type { Connection } from "@/types";

const h = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/services/sftpTarget", () => ({
  prepareSshDial: vi.fn(async () => [{ username: "admin", password: "pw" }, [], {}]),
}));
vi.mock("@/services/authPrompt", () => ({
  withConnectPrompts: (_event: string, _id: string, _conn: Connection, _jump: boolean, run: () => Promise<unknown>) => run(),
}));

import { telnetConnect } from "./telnet";

const host = (over: Partial<Connection> = {}) =>
  ({ id: "c1", host: "console.lab", port: 2001, username: "admin", auth_type: "password", connection_type: "telnet", ...over }) as Connection;

const sentOptions = () => {
  const calls = h.invoke.mock.calls as unknown as [string, { options: Record<string, unknown> }][];
  return calls[calls.length - 1][1].options;
};

beforeEach(() => h.invoke.mockClear());

test("the host's local echo override reaches the backend, and unset leaves it to the server", async () => {
  await telnetConnect(host({ telnet_local_echo: "off" }), "s1");
  expect(sentOptions().localEcho).toBe("off");
  await telnetConnect(host(), "s2");
  expect(sentOptions().localEcho).toBeUndefined();
});
