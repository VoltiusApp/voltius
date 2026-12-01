// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@/types";
import type { ExportBundle } from "./formats";
import type { ImportStores } from "./context";

const h = vi.hoisted(() => ({ stored: new Map<string, string>() }));
vi.mock("@/services/vault", () => ({
  getSecret: async () => null,
  storeSecret: async (k: string, v: string) => { h.stored.set(k, v); },
}));
import { fetchConnectionSecrets, fetchIdentitySecrets, storeConnectionSecrets, storeIdentitySecrets } from "./secretsLogic";
import { secretBearingTypes } from "./formats";
import { newImportCtx } from "./context";
import { runImport } from "./registry";

const PROXY_PASSWORD = ["proxy", "for", "test"].join("-");

const secrets: Record<string, string> = {
  "password:c1": "pw",
  "key:c1": "pk",
  "passphrase:c1": "pp",
  "proxy_password:c1": PROXY_PASSWORD,
  "knock_sequence:c1": "666/tcp",
};

describe("connection secrets round-trip", () => {
  it("exports the per-host proxy password with the other connection secrets", async () => {
    expect(await fetchConnectionSecrets("c1", async (k) => secrets[k] ?? null)).toEqual({
      password: "pw",
      private_key: "pk",
      passphrase: "pp",
      proxy_password: PROXY_PASSWORD,
      knock_sequence: "666/tcp",
    });
  });

  it("stores the knock sequence under the new connection id", async () => {
    const out: Record<string, string> = {};
    await storeConnectionSecrets({ knock_sequence: "666/tcp" }, "c2", async (k, v) => { out[k] = v; });
    expect(out).toEqual({ "knock_sequence:c2": "666/tcp" });
  });

  it("carries a host's TOTP secret through export and import", async () => {
    const stored = '{"v":1,"secret":"JBSWY3DPEHPK3PXP","autofill":false}';
    const out: Record<string, string> = {};
    const exported = await fetchConnectionSecrets("c1", async (k) => (k === "totp:c1" ? stored : null));
    expect(exported.totp).toBe(stored);
    await storeConnectionSecrets(exported, "c2", async (k, v) => { out[k] = v; });
    expect(out).toEqual({ "totp:c2": stored });
  });

  it("carries an identity's TOTP secret through export and import", async () => {
    const stored = '{"v":1,"secret":"JBSWY3DPEHPK3PXP","autofill":true}';
    const out: Record<string, string> = {};
    const exported = await fetchIdentitySecrets("i1", async (k) => (k === "identity:i1:totp" ? stored : null));
    expect(exported.totp).toBe(stored);
    await storeIdentitySecrets(exported, "i2", async (k, v) => { out[k] = v; });
    expect(out).toEqual({ "identity:i2:totp": stored });
  });

  it("stores the proxy password under the new connection id", async () => {
    const out: Record<string, string> = {};
    await storeConnectionSecrets({ proxy_password: PROXY_PASSWORD }, "c2", async (k, v) => { out[k] = v; });
    expect(out).toEqual({ "proxy_password:c2": PROXY_PASSWORD });
  });

  it("an import stores the proxy password as a secret and keeps it out of the saved host", async () => {
    h.stored.clear();
    const saved: object[] = [];
    const ctx = newImportCtx({
      vault_id: "personal", tag: "", skipDupes: false,
      existingConnections: [], existingKeys: [], existingIdentities: [], existingSnippets: [], existingPfRules: [], existingFolders: [],
      stores: {
        saveConnection: async (d: object) => { saved.push(d); return { id: "c-new", ...d } as Connection; },
      } as unknown as ImportStores,
    });
    const bundle = {
      version: 1, exported_at: "", folders: [], identities: [], keys: [], snippets: [], portForwardingRules: [],
      connections: [{
        _eid: "c0", host: "h", port: 22, username: "u", auth_type: "password", tags: [],
        proxy: { mode: "socks5", host: "p" }, proxy_password: PROXY_PASSWORD,
      }],
    } as unknown as ExportBundle;
    await runImport(bundle, ctx);
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty("proxy_password");
    expect(saved[0]).toMatchObject({ proxy: { mode: "socks5", host: "p" } });
    expect(h.stored.get(["proxy_password", "c-new"].join(":"))).toBe(PROXY_PASSWORD);
  });

  it("a proxy password alone marks the connections as secret-bearing", () => {
    const bundle = { connections: [{ proxy_password: "p" }], identities: [], keys: [] } as unknown as ExportBundle;
    expect(secretBearingTypes(bundle)).toEqual(["connections"]);
  });

  it("a TOTP secret alone marks hosts and identities as secret-bearing", () => {
    const bundle = { connections: [{ totp: "t" }], identities: [{ totp: "t" }], keys: [] } as unknown as ExportBundle;
    expect(secretBearingTypes(bundle)).toEqual(["connections", "identities"]);
  });
});
