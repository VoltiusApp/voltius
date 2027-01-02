import { expect, test } from "vitest";
import type { ConnectionFormData } from "@/types";
import { applyConnectionSettings, misfit } from "./connectionSettings";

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

test("changing one remote desktop setting keeps the others", () => {
  const saved = base({ connection_type: "rdp", rdp: { domain: "CORP", kdc: "kdc.corp" } });
  expect(applyConnectionSettings(saved, { rdp: { view_only: true } }).rdp).toEqual({ domain: "CORP", kdc: "kdc.corp", view_only: true });
  expect(applyConnectionSettings(saved, { rdp: { kdc: "" } }).rdp).toEqual({ domain: "CORP" });
  expect(applyConnectionSettings(saved, { rdp: null }).rdp).toBeUndefined();
});

test("null puts a web host back on HTTPS", () => {
  expect(applyConnectionSettings(base({ connection_type: "web", web_secure: false }), { web_secure: null }).web_secure).toBe(true);
});

test.each([
  ["telnet", { auth_type: "key" }], ["ftp", { identity_id: "i1" }], ["web", { jump_hosts: [{}] }],
  ["ftp", { settings: { proxy: { mode: "direct" } } }], ["rdp", { settings: { key_id: "k1" } }], ["vnc", { settings: { pre_command: "id" } }],
  ["ssh", { settings: { ftp_secure: true } }], ["database", { settings: { rdp: {} } }],
] as const)("a %s host refuses %o", (type, input) => {
  expect(misfit(type, input)).toContain(type);
});

test("each type takes the settings its form saves, and any can be cleared", () => {
  expect(misfit("telnet", { identity_id: "i1", jump_hosts: [{}], settings: { terminal_encoding: "gbk", proxy: { mode: "direct" } } })).toBeUndefined();
  expect(misfit("serial", { settings: { pre_command: "id" } })).toBeUndefined();
  expect(misfit("ftp", { settings: { key_id: null } })).toBeUndefined();
});
