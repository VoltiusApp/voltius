import { expect, test } from "vitest";
import type { ConnectionFormData } from "@/types";
import { applyConnectionSettings } from "./connectionSettings";

const base = (over: Partial<ConnectionFormData> = {}) => ({ tags: [], ...over }) as ConnectionFormData;

test("a written pre-command runs even on a host that follows the global one", () => {
  expect(applyConnectionSettings(base(), { pre_command: "cd /srv" }).pre_command_mode).toBe("custom");
  expect(applyConnectionSettings(base(), { pre_snippet_id: "s1" }).pre_command_mode).toBe("custom");
});

test("clearing it drops the marker so the host follows the global one again", () => {
  const next = applyConnectionSettings(base({ pre_command_mode: "custom" }), { pre_command: null });
  expect(next.pre_command_mode).toBeUndefined();
  expect(next.pre_command).toBeUndefined();
});
