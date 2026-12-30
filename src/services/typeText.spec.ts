import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ control: true, send: vi.fn(async (_id: string, _type: string, _data: Uint8Array) => {}) }));
vi.mock("@/stores/sessionStore", () => ({ encodeSessionText: (_id: string, text: string) => new TextEncoder().encode(text) }));
vi.mock("@/services/sessionInput", () => ({ sendSessionInput: h.send }));
vi.mock("@/services/broadcast", () => ({ hasInputControl: () => h.control }));

import { typeText } from "./typeText";

const sent = () => h.send.mock.calls.map(([id, type, data]) => [id, type, new TextDecoder().decode(data)]);

beforeEach(() => {
  h.control = true;
  h.send.mockClear();
});

test("Enter is a carriage return, as when the key is pressed", async () => {
  await typeText({ id: "s1", type: "telnet" }, "ops", true);
  await typeText({ id: "s2", type: "serial" }, "ops", false);
  expect(sent()).toEqual([["s1", "telnet", "ops\r"], ["s2", "serial", "ops"]]);
});

test("nothing is sent while someone else controls the terminal", async () => {
  h.control = false;
  await expect(typeText({ id: "s1", type: "ssh" }, "ops", true)).resolves.toBe(false);
  expect(h.send).not.toHaveBeenCalled();
});
