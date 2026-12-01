import { test, expect, vi } from "vitest";
import type { TFunction } from "i18next";

vi.mock("@/stores/shortcutStore", () => ({ getShortcutHint: () => "" }));
let mobileShell = false;
vi.mock("@/utils/platform", () => ({ isMobileShell: () => mobileShell }));

import { buildConnectionMenuItems } from "./connectionMenuItems";

const base = {
  t: ((k: string) => k) as unknown as TFunction,
  contributions: [],
  isSynced: true,
  pingDisabled: false,
  onToggleSync: () => {},
  onTogglePing: () => {},
};

test("Connect is offered only when the caller may connect", () => {
  const labels = (items: { label: string }[]) => items.map((i) => i.label);
  expect(labels(buildConnectionMenuItems({ ...base, onConnect: () => {} }))).toContain("common.action.connect");
  expect(labels(buildConnectionMenuItems(base))).not.toContain("common.action.connect");
});

test("Create desktop shortcut comes with Connect, on the desktop shell only", () => {
  const labels = (items: { label: string }[]) => items.map((i) => i.label);
  const onCreateShortcut = () => {};
  mobileShell = false;
  expect(labels(buildConnectionMenuItems({ ...base, onConnect: () => {}, onCreateShortcut }))).toContain("hosts.shortcut.create");
  expect(labels(buildConnectionMenuItems({ ...base, onCreateShortcut }))).not.toContain("hosts.shortcut.create");
  mobileShell = true;
  expect(labels(buildConnectionMenuItems({ ...base, onConnect: () => {}, onCreateShortcut }))).not.toContain("hosts.shortcut.create");
  mobileShell = false;
});
