import { expect, test } from "vitest";
import i18n from "@/i18n";
import type { VaultChange } from "@/services/vaultHistory/diff";
import { changeDetail, compareRows, fieldLabel, joinLabels, show } from "./presentation";

const t = i18n.t.bind(i18n);

const change = (over: Partial<VaultChange>): VaultChange => ({
  id: "1", type: "connection", file: "connections.json", kind: "modified", name: "n", changedFields: [], changedSecrets: [], ...over,
});

test("labels", () => {
  expect(fieldLabel(t, "steps")).toBe("Command");
  expect(fieldLabel(t, "username")).toBe("User");
});

test("steps render as command text, never JSON", () => {
  const steps = [{ kind: "script", content: "sudo nginx -s reload" }, { kind: "script", content: "echo ok" }];
  expect(show("steps", steps)).toBe("sudo nginx -s reload\necho ok");
  expect(show("steps", [{ kind: "transfer", from_path: "/a", to_path: "/b" }])).toBe("/a → /b");
  expect(show("steps", [])).toBe("—");
});

test("other arrays and objects get a readable form", () => {
  expect(show("tags", ["a", "b"])).toBe("a, b");
  expect(show("x", { mode: "socks5", port: 1080, nested: { a: 1 } })).toBe("mode: socks5, port: 1080");
  expect(show("x", { a: { b: 1 } })).toBe("—");
  expect(show("x", { a: "y".repeat(200) }).length).toBeLessThanOrEqual(80);
});

test("changed fields: secrets first, then fields, first label capitalised", () => {
  const c = change({ changedFields: ["port"], changedSecrets: ["connection:1:password"] });
  expect(changeDetail(t, c)).toBe("Password, port");
  expect(changeDetail(t, change({ changedFields: ["username", "host"] }))).toBe("Host, user");
  expect(joinLabels(["Port", "TOTP", "Host"])).toBe("Port, TOTP, host");
});

test("snippet steps change reads as Commande", () => {
  expect(changeDetail(t, change({ type: "snippet", changedFields: ["steps"] }))).toBe("Command");
});

test("added or removed key shows its type", () => {
  const key = change({ type: "key", kind: "removed", before: { key_type: "ed25519" } });
  expect(changeDetail(t, key)).toBe("SSH key ed25519");
  expect(changeDetail(t, change({ type: "key", kind: "removed", before: {} }))).toBe("SSH key");
});

test("compare rows: host, port, user, other fields, then secrets", () => {
  const c = change({
    changedFields: ["notes", "port"],
    changedSecrets: ["connection:1:password"],
    before: { host: "h", port: 22, username: "u", notes: "a" },
    now: { host: "h", port: 2222, username: "u", notes: "b" },
  });
  const rows = compareRows(t, c, { "connection:1:password": "x" }, { "connection:1:password": "y" });
  expect(rows.map((r) => r.key)).toEqual(["host", "port", "username", "notes", "connection:1:password"]);
  expect(rows.map((r) => r.differs)).toEqual([false, true, false, true, true]);
  expect(rows[2].label).toBe("User");
});
