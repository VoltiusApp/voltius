import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    doc: { version: 1, links: [] as unknown[] } as { version: 1; links: unknown[] },
    secrets: new Map<string, string>(),
    connections: [] as Record<string, unknown>[],
    teamConnections: {} as Record<string, Record<string, unknown>[]>,
    identities: [] as Record<string, unknown>[],
    keys: [] as Record<string, unknown>[],
    items: [] as { id: string }[],
    read: new Map<string, unknown>(),
    readGate: null as Promise<void> | null,
  };
  return {
    state,
    writes: [] as [string | null, string, string][],
    updates: [] as [string, Record<string, unknown>][],
  };
});

vi.mock("./api", () => ({
  pmStatus: vi.fn(async () => ({ state: "unlocked" })),
  pmList: vi.fn(async () => h.state.items),
  pmRead: vi.fn(async (_m: string, id: string) => {
    if (h.state.readGate) await h.state.readGate;
    return h.state.read.get(id);
  }),
  pmLinksLoad: vi.fn(async () => structuredClone(h.state.doc)),
  pmLinksSave: vi.fn(async (doc: typeof h.state.doc) => void (h.state.doc = structuredClone(doc))),
}));
vi.mock("@/services/vault", () => ({
  getLocalSecret: vi.fn(async (k: string) => h.state.secrets.get(`local:${k}`) ?? null),
  storeLocalSecret: vi.fn(async (k: string, v: string) => void h.state.secrets.set(`local:${k}`, v)),
}));
vi.mock("@/services/secretRouting", () => ({
  teamIdOfVault: (v?: string | null) => (v && v.startsWith("team") ? v : null),
  readSecretAt: vi.fn(async (team: string | null, k: string) => h.state.secrets.get(`${team}:${k}`) ?? null),
  writeSecretAt: vi.fn(async (team: string | null, k: string, v: string) => {
    h.writes.push([team, k, v]);
    h.state.secrets.set(`${team}:${k}`, v);
  }),
  removeSecretAt: vi.fn(async (team: string | null, k: string) => void h.state.secrets.delete(`${team}:${k}`)),
}));
vi.mock("@/stores/connectionStore", () => ({
  connectionToFormData: (c: Record<string, unknown>) => ({ ...c }),
  useConnectionStore: {
    getState: () => ({
      connections: h.state.connections,
      teamConnections: h.state.teamConnections,
      updateConnection: async (id: string, data: Record<string, unknown>) => void h.updates.push([id, data]),
    }),
  },
}));
vi.mock("@/stores/identityStore", () => ({
  identityToFormData: (i: Record<string, unknown>) => ({ ...i }),
  useIdentityStore: { getState: () => ({ identities: h.state.identities, teamIdentities: {}, updateIdentity: async () => {} }) },
}));
vi.mock("@/services/keyFormData", () => ({ keyToFormData: (k: Record<string, unknown>) => ({ ...k }) }));
vi.mock("@/stores/keyStore", () => ({
  useKeyStore: {
    getState: () => ({
      keys: h.state.keys,
      teamKeys: {},
      updateKey: async (id: string, data: Record<string, unknown>) => void h.updates.push([id, data]),
    }),
  },
}));

import { addLinks, applyDecision, checkManager, newLink } from "./check";
import type { PmSecret } from "./api";

const secret = (over: Partial<PmSecret>): PmSecret => ({
  username: null, password: null, privateKey: null, publicKey: null, totp: null, host: null, port: null, ...over,
});

beforeEach(() => {
  h.state.doc = { version: 1, links: [] };
  h.state.secrets = new Map();
  h.state.connections = [];
  h.state.teamConnections = {};
  h.state.identities = [];
  h.state.keys = [];
  h.state.items = [];
  h.state.read = new Map();
  h.state.readGate = null;
  h.writes.length = 0;
  h.updates.length = 0;
});

describe("checkManager and applyDecision", () => {
  it("finds a host in a team vault and writes the taken-over password there, and never reports a TOTP it can't take", async () => {
    h.state.teamConnections = { "team-1": [{ id: "c1", name: "db", host: "db", port: 22, username: "root", vault_id: "team-1" }] };
    h.state.secrets.set("team-1:password:c1", "old");
    const before = secret({ host: "db", username: "root", password: "old" });
    await addLinks([await newLink("bitwarden", "l1", [{ kind: "connection", id: "c1" }], before)]);
    h.state.items = [{ id: "l1" }];
    h.state.read.set("l1", secret({ host: "db", username: "root", password: "new", totp: "JBSWY3DPEHPK3PXP" }));

    const { pending } = await checkManager("bitwarden", true);
    expect(pending).toHaveLength(1);
    expect(pending[0].changes.map((c) => [c.field, c.hereChanged])).toEqual([["password", false]]);

    await applyDecision(pending[0], { password: true });
    expect(h.writes).toEqual([["team-1", "password:c1", "new"]]);
    expect((await checkManager("bitwarden", true)).pending).toEqual([]);
  });

  it("does not report a TOTP value Voltius can't compute codes from", async () => {
    h.state.connections = [{ id: "c1", host: "db", port: 22, username: "", vault_id: "personal" }];
    await addLinks([await newLink("bitwarden", "l1", [{ kind: "connection", id: "c1" }], secret({ host: "db" }))]);
    h.state.items = [{ id: "l1" }];
    h.state.read.set("l1", secret({ host: "db", totp: "steam://ABCDEF" }));
    expect((await checkManager("bitwarden", true)).pending).toEqual([]);
  });

  it("does not mistake the Voltius defaults for local edits", async () => {
    h.state.connections = [{ id: "c1", host: "db", port: 22, username: "", vault_id: "personal" }];
    await addLinks([await newLink("onepassword", "l1", [{ kind: "connection", id: "c1" }], secret({ host: "db" }))]);
    h.state.items = [{ id: "l1" }];
    h.state.read.set("l1", secret({ host: "db", username: "admin" }));
    const { pending } = await checkManager("onepassword", true);
    expect(pending[0].changes).toEqual([{ field: "username", there: "changed", hereChanged: false }]);
  });

  it("drops a link whose objects were deleted in Voltius", async () => {
    await addLinks([await newLink("bitwarden", "gone", [{ kind: "connection", id: "deleted" }], secret({ host: "x" }))]);
    h.state.items = [{ id: "gone" }];
    h.state.read.set("gone", secret({ host: "y" }));
    expect((await checkManager("bitwarden", true)).pending).toEqual([]);
    expect(h.state.doc.links).toEqual([]);
  });

  it("stops reporting a removed entry once the user keeps the link", async () => {
    h.state.connections = [{ id: "c1", host: "db", port: 22, username: "", vault_id: "personal" }];
    await addLinks([await newLink("bitwarden", "l1", [{ kind: "connection", id: "c1" }], secret({ host: "db" }))]);
    const first = await checkManager("bitwarden", true);
    expect(first.pending[0].changes[0].there).toBe("removed");
    await applyDecision(first.pending[0], { "*": false });
    expect((await checkManager("bitwarden", true)).pending).toEqual([]);
  });

  it("keeps a link added while a check is running", async () => {
    h.state.connections = [
      { id: "c1", host: "db", port: 22, username: "", vault_id: "personal" },
      { id: "c2", host: "web", port: 22, username: "", vault_id: "personal" },
    ];
    await addLinks([await newLink("bitwarden", "l1", [{ kind: "connection", id: "c1" }], secret({ host: "db" }))]);
    h.state.items = [{ id: "l1" }];
    h.state.read.set("l1", secret({ host: "db" }));
    let open!: () => void;
    h.state.readGate = new Promise((r) => (open = r));
    const check = checkManager("bitwarden", true);
    await new Promise((r) => setTimeout(r, 0));
    await addLinks([await newLink("bitwarden", "l2", [{ kind: "connection", id: "c2" }], secret({ host: "web" }))]);
    open();
    await check;
    expect((h.state.doc.links as { itemId: string }[]).map((l) => l.itemId).sort()).toEqual(["l1", "l2"]);
  });

  it("a new public key takes the private key along", async () => {
    h.state.keys = [{ id: "k1", vault_id: "personal" }];
    h.state.secrets.set("null:key:k1:private", "PRIV-OLD");
    h.state.secrets.set("null:key:k1:public", "ssh-ed25519 OLD");
    await addLinks([await newLink("onepassword", "k", [{ kind: "key", id: "k1" }], secret({ privateKey: "PRIV-OLD", publicKey: "ssh-ed25519 OLD" }))]);
    h.state.items = [{ id: "k" }];
    h.state.read.set("k", secret({ privateKey: "PRIV-NEW", publicKey: "ssh-ed25519 NEW" }));
    const { pending } = await checkManager("onepassword", true);
    expect(pending[0].changes.map((c) => c.field)).toEqual(["publicKey"]);
    await applyDecision(pending[0], { publicKey: true });
    expect(h.writes).toEqual([[null, "key:k1:private", "PRIV-NEW"], [null, "key:k1:public", "ssh-ed25519 NEW"]]);
  });

  it("a new public key without its private half is left pending, never wiping the stored key", async () => {
    h.state.keys = [{ id: "k1", vault_id: "personal" }];
    h.state.secrets.set("null:key:k1:private", "PRIV-OLD");
    h.state.secrets.set("null:key:k1:public", "ssh-ed25519 OLD");
    await addLinks([await newLink("onepassword", "k", [{ kind: "key", id: "k1" }], secret({ privateKey: "PRIV-OLD", publicKey: "ssh-ed25519 OLD" }))]);
    h.state.items = [{ id: "k" }];
    h.state.read.set("k", secret({ publicKey: "ssh-ed25519 NEW" }));
    const { pending } = await checkManager("onepassword", true);
    await applyDecision(pending[0], { publicKey: true });
    expect(h.writes).toEqual([]);
    expect(h.state.secrets.get("null:key:k1:private")).toBe("PRIV-OLD");
    expect((await checkManager("onepassword", true)).pending[0].changes.map((c) => c.field)).toEqual(["publicKey"]);
  });

  it("a new key pair updates the key's type", async () => {
    h.state.keys = [{ id: "k1", vault_id: "personal", key_type: "ED25519" }];
    await addLinks([await newLink("onepassword", "k", [{ kind: "key", id: "k1" }], secret({ publicKey: "ssh-ed25519 OLD" }))]);
    h.state.items = [{ id: "k" }];
    const rsa = "-----BEGIN RSA PRIVATE KEY-----\nX\n-----END RSA PRIVATE KEY-----";
    h.state.read.set("k", secret({ privateKey: rsa, publicKey: "ssh-rsa NEW" }));
    const { pending } = await checkManager("onepassword", true);
    await applyDecision(pending[0], { publicKey: true });
    expect(h.updates).toEqual([["k1", expect.objectContaining({ key_type: "RSA" })]]);
  });
});
