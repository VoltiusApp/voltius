// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from "vitest";
import type { SshKey } from "@/types";

const h = vi.hoisted(() => ({
  storeSecret: vi.fn(),
  deleteSecret: vi.fn(async () => {}),
  saveKey: vi.fn(async () => ({ id: "new", vault_id: "personal" })),
  updateKey: vi.fn(),
  updateIdentity: vi.fn(),
  saveIdentity: vi.fn(),
  calls: [] as string[],
  moveWithSecrets: vi.fn(),
  realMove: null as unknown as (...a: never[]) => Promise<void>,
  getSecret: vi.fn(),
  keys: [] as { id: string; vault_id: string }[],
}));
const { storeSecret, deleteSecret, saveKey, updateKey } = h;

vi.mock("@/services/vault", () => ({ storeSecret: h.storeSecret, deleteSecret: h.deleteSecret, getSecret: h.getSecret }));
vi.mock("@/stores/keyStore", () => ({ useKeyStore: { getState: () => ({ saveKey: h.saveKey, updateKey: h.updateKey }) }, findAnyKey: (id: string) => h.keys.find((k) => k.id === id) }));
vi.mock("@/stores/identityStore", () => ({
  useIdentityStore: { getState: () => ({ updateIdentity: h.updateIdentity, saveIdentity: h.saveIdentity }) },
}));
vi.mock("@/services/vaultObjectSecrets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/vaultObjectSecrets")>();
  h.realMove = actual.moveWithSecrets;
  return { ...actual, moveWithSecrets: h.moveWithSecrets };
});

import { saveKeyFromForm, saveIdentityFromForm, unlinkIdentityFromHost } from "./keychainForm";
import { TeamSecretUploadError } from "@/services/secretRouting";
import type { Identity } from "@/types";

const existing = { id: "k1", vault_id: "personal" } as SshKey;

beforeEach(() => {
  vi.clearAllMocks();
  h.calls.length = 0;
  h.keys = [];
  h.moveWithSecrets.mockImplementation(async (...a: never[]) => {
    h.calls.push("move");
    await h.realMove(...a);
  });
  h.updateKey.mockImplementation(async () => { h.calls.push("update"); });
  h.updateIdentity.mockImplementation(async () => { h.calls.push("update"); });
  h.storeSecret.mockImplementation(async (k: string) => { h.calls.push(`store ${k}`); });
});

describe("editing hands the edited fields to the move", () => {
  test("a key passes its halves, written after a same-location update", async () => {
    await saveKeyFromForm(existing, { tags: [], vault_id: "v-other" }, null, null, "pass", "personal", () => {});
    expect(h.moveWithSecrets).toHaveBeenCalledWith("key", existing, "v-other", expect.any(Function), [
      ["key:k1:private", null], ["key:k1:public", null], ["key:k1:passphrase", "pass"],
    ]);
    expect(updateKey).toHaveBeenCalledWith("k1", { tags: [], vault_id: "v-other" });
    expect(h.calls).toEqual(["move", "update", "store key:k1:passphrase"]);
  });

  test("an identity passes its password, written after a same-location update", async () => {
    const identity = { id: "i1", vault_id: "v-other" } as Identity;
    await saveIdentityFromForm(identity, { vault_id: "personal" } as never, "pw", undefined, { current: null }, "personal", () => {});
    expect(h.moveWithSecrets).toHaveBeenCalledWith("identity", identity, "personal", expect.any(Function), [
      ["identity:i1:password", "pw"], ["identity:i1:totp", null],
    ]);
    expect(h.updateIdentity).toHaveBeenCalledWith("i1", { vault_id: "personal" });
    expect(h.calls).toEqual(["move", "update", "store identity:i1:password"]);
  });
});

describe("saveKeyFromForm", () => {
  test("creates the key, then stores each half under its own secret name", async () => {
    await saveKeyFromForm(null, { tags: [] }, "PRIV", "PUB", "pass", "personal", () => {});
    expect(saveKey).toHaveBeenCalledWith({ tags: [], vault_id: "personal" });
    expect(storeSecret.mock.calls).toEqual([
      ["key:new:private", "PRIV"],
      ["key:new:public", "PUB"],
      ["key:new:passphrase", "pass"],
    ]);
    expect(deleteSecret).not.toHaveBeenCalled();
  });

  test("a null half is left untouched, an emptied one is deleted on edit", async () => {
    await saveKeyFromForm(existing, { tags: [] }, null, "", "pass", "personal", () => {});
    expect(updateKey).toHaveBeenCalledWith("k1", { tags: [] });
    expect(storeSecret.mock.calls).toEqual([["key:k1:passphrase", "pass"]]);
    expect(deleteSecret.mock.calls).toEqual([["key:k1:public"]]);
  });

  test("an empty half on create writes nothing rather than deleting", async () => {
    await saveKeyFromForm(null, { tags: [] }, "PRIV", "", "", "personal", () => {});
    expect(storeSecret.mock.calls).toEqual([["key:new:private", "PRIV"]]);
    expect(deleteSecret).not.toHaveBeenCalled();
  });
});

describe("saveIdentityFromForm", () => {
  test("an inline key is filed in the identity's vault, not the personal one", async () => {
    h.saveIdentity.mockResolvedValue({ id: "i-new" });
    await saveIdentityFromForm(null, { username: "root", tags: [] }, null, { privateKey: "PRIV", publicKey: "" }, { current: null }, "team-1", () => {});
    expect(saveKey).toHaveBeenCalledWith(expect.objectContaining({ vault_id: "team-1" }));
  });

  test("an inline key not edited since its last save is linked, but not stored again", async () => {
    h.saveIdentity.mockResolvedValue({ id: "i-new" });
    await saveIdentityFromForm(null, { username: "root", tags: [] }, null, { privateKey: null, publicKey: null }, { current: "k-inline" }, "personal", () => {});
    expect(saveKey).not.toHaveBeenCalled();
    expect(storeSecret).not.toHaveBeenCalled();
    expect(h.saveIdentity).toHaveBeenCalledWith(expect.objectContaining({ key_id: "k-inline" }));
  });

  test("an inline key made after another choice was saved is a new key", async () => {
    const holder = { current: null as string | null };
    const save = (material?: { privateKey: string; publicKey: string }) =>
      saveIdentityFromForm({ id: "i1", vault_id: "personal" } as Identity, { username: "root", tags: [] }, null, material, holder, "personal", () => {});
    saveKey.mockResolvedValueOnce({ id: "k-first", vault_id: "personal" }).mockResolvedValueOnce({ id: "k-second", vault_id: "personal" });
    await save({ privateKey: "FIRST", publicKey: "" });
    await save();
    await save({ privateKey: "SECOND", publicKey: "" });
    expect(storeSecret.mock.calls).toEqual([["key:k-first:private", "FIRST"], ["key:k-second:private", "SECOND"]]);
    expect(updateKey).not.toHaveBeenCalled();
  });

  test("an inline key follows its identity to another vault with its stored halves", async () => {
    const made = { id: "k-inline", vault_id: "personal" };
    h.keys = [made];
    await saveIdentityFromForm({ id: "i1", vault_id: "personal" } as Identity, { username: "root", tags: [], vault_id: "v-other" }, null, { privateKey: null, publicKey: "" }, { current: "k-inline" }, "personal", () => {});
    expect(h.moveWithSecrets).toHaveBeenCalledWith("key", made, "v-other", expect.any(Function), [["key:k-inline:private", null], ["key:k-inline:public", ""]]);
    expect(updateKey).toHaveBeenCalledWith("k-inline", expect.objectContaining({ vault_id: "v-other" }));
    expect(deleteSecret.mock.calls).toEqual([["key:k-inline:public"]]);
  });
});

describe("a new object whose secret save fails", () => {
  const refused = new TeamSecretUploadError("k", new Error("403"));

  test("a key is announced first, so the next save edits it instead of creating another", async () => {
    h.storeSecret.mockRejectedValue(refused);
    const created = vi.fn();

    await expect(saveKeyFromForm(null, { tags: [] }, "PRIV", null, null, "team-1", created)).rejects.toBe(refused);

    expect(created).toHaveBeenCalledWith({ id: "new", vault_id: "personal" });
  });

  test("an identity is announced first too", async () => {
    h.saveIdentity.mockResolvedValue({ id: "i-new" });
    h.storeSecret.mockRejectedValue(refused);
    const created = vi.fn();

    await expect(
      saveIdentityFromForm(null, { username: "root", tags: [] }, "pw", undefined, { current: null }, "team-1", created),
    ).rejects.toBe(refused);

    expect(created).toHaveBeenCalledWith({ id: "i-new" });
  });

  test("an edit announces nothing", async () => {
    const created = vi.fn();
    await saveKeyFromForm(existing, { tags: [] }, null, null, null, "personal", created);
    expect(created).not.toHaveBeenCalled();
  });
});

describe("unlinkIdentityFromHost", () => {
  const identity = { id: "i1", username: "root", key_id: "k1" } as Identity;
  const host = { id: "c1", name: "web", host: "h", port: 22, tags: [] } as never;

  test("copies the identity's credentials onto the host and survives a failed team upload", async () => {
    h.getSecret.mockImplementation(async (k: string) => (k === "identity:i1:password" ? "pw" : k === "key:k1:private" ? "pem" : null));
    h.storeSecret.mockRejectedValue(new TeamSecretUploadError("password:c1", new Error("429")));
    const updateConnection = vi.fn(async () => {});

    await expect(unlinkIdentityFromHost(identity, host, updateConnection)).resolves.toBeUndefined();

    expect(updateConnection).toHaveBeenCalledWith("c1", expect.objectContaining({ identity_id: undefined, auth_type: "key", username: "root" }));
    expect(h.storeSecret.mock.calls).toEqual([["password:c1", "pw"], ["key:c1", "pem"]]);
  });

  test("keeps the host's other settings", async () => {
    h.getSecret.mockResolvedValue(null);
    h.storeSecret.mockResolvedValue(undefined);
    const port_knock = { enabled: true, window_secs: 30 };
    const proxy = { mode: "socks5" as const, host: "p", port: 1080 };
    const gated = { id: "c1", name: "web", host: "h", port: 22, tags: [], identity_id: "i1", port_knock, proxy } as never;
    const updateConnection = vi.fn(async () => {});
    await unlinkIdentityFromHost(identity, gated, updateConnection);
    expect(updateConnection).toHaveBeenCalledWith("c1", expect.objectContaining({ port_knock, proxy, identity_id: undefined }));
  });

  test("any other storage failure still reaches the caller and leaves the host linked", async () => {
    h.getSecret.mockResolvedValue("pw");
    h.storeSecret.mockRejectedValue(new Error("vault locked"));
    const updateConnection = vi.fn(async () => {});
    await expect(unlinkIdentityFromHost(identity, host, updateConnection)).rejects.toThrow("vault locked");
    expect(updateConnection).not.toHaveBeenCalled();
  });

  test("a credential that cannot be read leaves the host linked", async () => {
    h.getSecret.mockImplementation(async (k: string) => {
      if (k === "key:k1:private") throw new Error("team vault unavailable");
      return "pw";
    });
    const updateConnection = vi.fn(async () => {});
    await expect(unlinkIdentityFromHost(identity, host, updateConnection)).rejects.toThrow("team vault unavailable");
    expect(updateConnection).not.toHaveBeenCalled();
    expect(h.storeSecret).not.toHaveBeenCalled();
  });
});
