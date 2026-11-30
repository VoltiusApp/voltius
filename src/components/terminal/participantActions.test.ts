// @vitest-environment jsdom
import { test, expect, vi } from "vitest";
import { controlActionFor } from "./participantActions";

const ops = () => ({ grant: vi.fn(), revoke: vi.fn() });
const t = (k: string) => k;
const host = { role: "host" as const, myUserId: "h", controlHolder: "", ended: false };
const guest = { ...host, role: "guest" as const, myUserId: "g" };

test("the host hands control to anyone who doesn't hold it, without a request", () => {
  const o = ops();
  const a = controlActionFor(host, "g", o, t)!;
  expect(a.slug).toBe("give-control");
  expect(a.disabledReason).toBeUndefined();
  a.run();
  expect(o.grant).toHaveBeenCalledWith("g");
});

test("the host takes control back on its holder's avatar", () => {
  const o = ops();
  const a = controlActionFor({ ...host, controlHolder: "g" }, "g", o, t)!;
  expect(a.slug).toBe("take-back-control");
  a.run();
  expect(o.revoke).toHaveBeenCalledOnce();
});

test("your own avatar offers nothing", () => {
  for (const holder of ["", "h", "g"]) expect(controlActionFor({ ...host, controlHolder: holder }, "h", ops(), t)).toBeNull();
});

test("a guest sees the handover greyed out with the reason, and it does nothing", () => {
  const o = ops();
  const a = controlActionFor(guest, "x", o, t)!;
  expect(a).toMatchObject({ slug: "give-control", disabledReason: "terminal.multiplayerBar.hostOnly" });
  a.run();
  expect(o.grant).not.toHaveBeenCalled();
  expect(controlActionFor(guest, "g", o, t)).toBeNull();
  expect(controlActionFor({ ...guest, controlHolder: "x" }, "x", o, t)).toBeNull();
});

test("an ended session offers nothing", () => {
  expect(controlActionFor({ ...host, ended: true }, "g", ops(), t)).toBeNull();
});
