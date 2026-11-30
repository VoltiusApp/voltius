// @vitest-environment jsdom
import { test, expect, vi } from "vitest";
import { participantActions } from "./participantActions";

const ops = () => ({ grant: vi.fn(), revoke: vi.fn(), release: vi.fn(), remove: vi.fn(), copyHandle: vi.fn() });
const t = (k: string) => k;
const host = { role: "host" as const, myUserId: "h", controlHolder: "", ended: false };
const guest = { ...host, role: "guest" as const, myUserId: "g" };
const person = (user_id: string) => ({ user_id, handle: `${user_id}-handle` });
const slugs = (actions: { slug: string }[]) => actions.map((a) => a.slug);

test("the host hands control to anyone who doesn't hold it, copies their handle, or removes them", () => {
  const o = ops();
  const actions = participantActions(host, person("g"), o, t);
  expect(slugs(actions)).toEqual(["give-control", "copy-handle", "remove"]);
  actions.forEach((a) => {
    expect(a.disabledReason).toBeUndefined();
    a.run();
  });
  expect(o.grant).toHaveBeenCalledWith("g");
  expect(o.copyHandle).toHaveBeenCalledWith("g-handle");
  expect(o.remove).toHaveBeenCalledWith("g");
});

test("the host takes control back on its holder's avatar", () => {
  const o = ops();
  const [first] = participantActions({ ...host, controlHolder: "g" }, person("g"), o, t);
  expect(first.slug).toBe("take-back-control");
  first.run();
  expect(o.revoke).toHaveBeenCalledOnce();
});

test("your own avatar only copies your handle, plus hand-back for a guest holding control", () => {
  for (const holder of ["", "h", "g"]) expect(slugs(participantActions({ ...host, controlHolder: holder }, person("h"), ops(), t))).toEqual(["copy-handle"]);
  expect(slugs(participantActions(guest, person("g"), ops(), t))).toEqual(["copy-handle"]);
  const o = ops();
  const [handBack] = participantActions({ ...guest, controlHolder: "g" }, person("g"), o, t);
  expect(handBack.slug).toBe("hand-back-control");
  handBack.run();
  expect(o.release).toHaveBeenCalledOnce();
});

test("a guest sees the host's actions greyed out with the reason, and they do nothing", () => {
  const o = ops();
  const actions = participantActions(guest, person("x"), o, t);
  expect(slugs(actions)).toEqual(["give-control", "copy-handle", "remove"]);
  for (const a of actions.filter((a) => a.slug !== "copy-handle")) {
    expect(a.disabledReason).toBe("terminal.multiplayerBar.hostOnly");
    a.run();
  }
  expect(o.grant).not.toHaveBeenCalled();
  expect(o.remove).not.toHaveBeenCalled();
  expect(slugs(participantActions({ ...guest, controlHolder: "x" }, person("x"), o, t))).toEqual(["copy-handle", "remove"]);
});

test("an ended session still copies a handle, and offers nothing else", () => {
  expect(slugs(participantActions({ ...host, ended: true }, person("g"), ops(), t))).toEqual(["copy-handle"]);
});
