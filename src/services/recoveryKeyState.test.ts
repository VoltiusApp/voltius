// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { expectRecoveryKey, mayBeOnlyCopy, noteServerRecoveryKey, recoveryKeyState, rememberRecoveryKey } from "./recoveryKeyState";

beforeEach(() => localStorage.clear());

test.each(["unsaved", "received"] as const)("what was expected before a crash still counts: %s", (state) => {
  expectRecoveryKey(state);
  noteServerRecoveryKey("acc", true);
  expect(recoveryKeyState("acc")).toBe(state);
  expect(mayBeOnlyCopy("acc")).toBe(true);
  noteServerRecoveryKey("other", true);
  expect(recoveryKeyState("other")).toBe("saved");
});

test("the server never overrules what this device knows, and a chosen password ends it", () => {
  rememberRecoveryKey("acc", "unsaved");
  noteServerRecoveryKey("acc", true);
  expect(recoveryKeyState("acc")).toBe("unsaved");
  noteServerRecoveryKey("acc", false);
  expect(recoveryKeyState("acc")).toBeNull();
  expect(mayBeOnlyCopy("acc")).toBe(false);
});
