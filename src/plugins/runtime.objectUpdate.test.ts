// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => {
  const table = () => {
    let rows: Record<string, unknown>[] = [];
    return {
      reset: (row: Record<string, unknown>) => { rows = [row]; },
      list: vi.fn(async () => rows),
      update: vi.fn(async (id: string, data: Record<string, unknown>) => {
        rows = rows.map((row) => (row.id === id ? { ...row, ...data } : row));
        return rows.find((row) => row.id === id);
      }),
    };
  };
  return { keys: table(), identities: table() };
});
vi.mock("@/services/keys", () => ({ listKeys: h.keys.list, updateKey: h.keys.update }));
vi.mock("@/services/identities", () => ({ listIdentities: h.identities.list, updateIdentity: h.identities.update }));
vi.mock("@/stores/syncAfterEdit", () => ({ syncAfterEdit: vi.fn() }));
vi.mock("@/services/auditMutations", () => ({ reportAuditMutation: vi.fn() }));

import { createHostPluginAPI } from "./runtime";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";

const CERT = "ssh-ed25519-cert-v01@openssh.com AAAA alice";
const placed = { vault_id: "personal", folder_id: "f1", pinned: true, tags: ["a"], created_at: "", updated_at: "", clocks: {} };
const key = { ...placed, id: "k1", name: "Deploy", key_type: "ed25519", certificate: "old-cert" };
const identity = { ...placed, id: "i1", name: "root", username: "root", key_id: "k1" };

beforeEach(async () => {
  h.keys.reset(key);
  h.identities.reset(identity);
  await useKeyStore.getState().loadKeys();
  await useIdentityStore.getState().loadIdentities();
});

test("the identity store holds the new username, and the rest is kept", async () => {
  await createHostPluginAPI("test:identity-update", ["identities:write"]).identities.update("i1", { username: "deploy" });
  expect(useIdentityStore.getState().identities[0]).toMatchObject({ ...identity, username: "deploy" });
});

test("the key store holds the new certificate, and the rest is kept", async () => {
  await createHostPluginAPI("test:key-update", ["keys:write"]).keys.update("k1", { certificate: CERT });
  expect(useKeyStore.getState().keys[0]).toMatchObject({ ...key, certificate: CERT });
});

test("text that is not a certificate is refused, and the saved one stays", async () => {
  const { keys } = createHostPluginAPI("test:key-bad-cert", ["keys:write"]);
  await expect(keys.update("k1", { certificate: "ssh-ed25519 AAAA alice" })).rejects.toThrow(/not an OpenSSH certificate/);
  expect(useKeyStore.getState().keys[0]).toMatchObject(key);
});

test("a new key is not saved with text that is not a certificate", async () => {
  const { keys } = createHostPluginAPI("test:key-create-cert", ["keys:write"]);
  await expect(keys.create({ certificate: "nope" }, "PRIVATE")).rejects.toThrow(/not an OpenSSH certificate/);
});

test("an id outside the user's own vaults is refused", async () => {
  const api = createHostPluginAPI("test:foreign-update", ["identities:write", "keys:write"]);
  await expect(api.identities.update("team-i", { username: "x" })).rejects.toThrow(/own vaults/);
  await expect(api.keys.update("team-k", { name: "x" })).rejects.toThrow(/own vaults/);
});
