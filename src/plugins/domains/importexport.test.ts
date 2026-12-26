// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const conn = { id: "c1", name: "web", host: "h", port: 22, username: "u", vault_id: "personal" };

// Mutable, so a test can model "empty until the loader runs": the real
// keyStore starts empty/stale until loadKeys() is awaited (boot, or a UI
// action) — an MCP-only write never triggers that.
const { keyState } = vi.hoisted(() => ({ keyState: { keys: [] as { id: string; private_key?: string }[] } }));
const newKey = { id: "k1", private_key: "MCP-CREATED-KEY" };

vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: { getState: () => ({
    connections: [conn], teamConnections: {},
    saveConnection: vi.fn(async () => conn), updateConnection: vi.fn(async () => {}),
    loadConnections: vi.fn(async () => {}),
  }) },
}));
vi.mock("@/stores/identityStore", () => ({
  useIdentityStore: { getState: () => ({ identities: [], teamIdentities: {}, saveIdentity: vi.fn(), loadIdentities: vi.fn(async () => {}) }) },
}));
vi.mock("@/stores/keyStore", () => ({
  useKeyStore: { getState: () => ({
    keys: keyState.keys, teamKeys: {}, saveKey: vi.fn(),
    loadKeys: vi.fn(async () => { keyState.keys = [newKey]; }),
  }) },
}));
vi.mock("@/stores/folderStore", () => ({
  useFolderStore: { getState: () => ({ folders: [], teamFolders: {}, saveFolder: vi.fn(), loadFolders: vi.fn(async () => {}) }) },
}));
vi.mock("@/stores/snippetStore", () => ({
  useSnippetStore: { getState: () => ({ snippets: [], teamSnippets: {}, createSnippet: vi.fn(), updateSnippet: vi.fn(), loadSnippets: vi.fn(async () => {}) }) },
}));
const teamSnippetFolder = { id: "sf1", name: "Team Folder" };
vi.mock("@/stores/snippetFolderStore", () => ({
  useSnippetFolderStore: { getState: () => ({
    folders: [], teamSnippetFolders: { "team-a": [teamSnippetFolder] },
    saveFolder: vi.fn(), loadFolders: vi.fn(async () => {}),
  }) },
}));
vi.mock("@/stores/portForwardingStore", () => ({
  usePortForwardingStore: { getState: () => ({ rules: [], teamRules: {}, createRule: vi.fn(), loadRules: vi.fn(async () => {}) }) },
}));
vi.mock("@/stores/teamStore", () => ({ useTeamStore: { getState: () => ({ teams: [{ id: "team-a" }] }) } }));

// formats.ts and importers.ts are NOT mocked: the round-trip test below only
// proves anything if the real encryptText/decryptText/detectFormat/fromJSON run.
vi.mock("@/services/import-export/registry", () => ({
  HANDLERS: [
    { key: "connections", jsonOnly: false },
    { key: "identities", jsonOnly: true },
    { key: "keys", jsonOnly: true },
    { key: "snippets", jsonOnly: true },
    { key: "portForwardingRules", jsonOnly: true },
  ],
  // Respects `enabled`, like the real buildBundle: a disabled type's slot is
  // empty, which is what the CSV masking test below needs to be meaningful.
  buildBundle: vi.fn(async (enabled: Record<string, boolean>) => ({
    version: 1, exported_at: "", folders: [],
    connections: enabled.connections ? [{ _eid: "e1", name: "web", password: "hunter2" }] : [],
    identities: enabled.identities ? [{ _eid: "i1", username: "u", password: "hunter2" }] : [],
    keys: [], snippets: [], portForwardingRules: [],
  })),
  runImport: vi.fn(async () => ({ imported: 1, errors: 0 })),
  // Faithful to the real reloadAll (registry.ts): actually awaits the seven
  // loaders it's given, rather than a no-op stub — otherwise no test could
  // ever observe a store being refreshed before it's read.
  reloadAll: vi.fn(async (r: Record<string, () => Promise<unknown>>) => {
    await Promise.all(Object.values(r).map((fn) => fn()));
  }),
}));

import { exportObjects, importObjects } from "./importexport";

beforeEach(() => {
  vi.clearAllMocks();
  keyState.keys = [];
});

describe("import/export domain", () => {
  it("refuses a secret-bearing export without a passphrase, naming the types", async () => {
    const r = await exportObjects({ vaultIds: ["personal"], types: ["connections"], format: "json" });
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain("connections");
  });

  it("encrypts when a passphrase is given", async () => {
    const r = await exportObjects({ vaultIds: ["personal"], types: ["connections"], format: "json", passphrase: "pw" });
    expect(r.ok).toBe(true);
    const res = (r as { result: { content: string; encrypted: boolean } }).result;
    expect(res.encrypted).toBe(true);
    expect(res.content).not.toContain("hunter2");
  });

  it("round-trips: what it encrypts, importObjects decrypts", async () => {
    const e = await exportObjects({ vaultIds: ["personal"], types: ["connections"], format: "json", passphrase: "pw" });
    const content = (e as { result: { content: string } }).result.content;
    const i = await importObjects({ content, vaultId: "personal", passphrase: "pw", dryRun: false });
    expect(i).toEqual({ ok: true, result: expect.objectContaining({ imported: 1, dryRun: false }) });
  });

  it("refuses encrypted input with no passphrase", async () => {
    const e = await exportObjects({ vaultIds: ["personal"], types: ["connections"], format: "json", passphrase: "pw" });
    const content = (e as { result: { content: string } }).result.content;
    const r = await importObjects({ content, vaultId: "personal", dryRun: false });
    expect(r.ok).toBe(false);
  });

  it("merges team snippet folders into the store slices passed to buildBundle", async () => {
    const { buildBundle } = await import("@/services/import-export/registry");
    await exportObjects({ vaultIds: ["personal"], types: ["connections"], format: "json", passphrase: "pw" });
    const stores = vi.mocked(buildBundle).mock.calls[0][1];
    expect(stores.snippetFolders.map((f) => f.id)).toContain(teamSnippetFolder.id);
  });

  it("masks jsonOnly types out of a CSV export: no refusal for a passphrase, no identities in counts", async () => {
    const r = await exportObjects({
      vaultIds: ["personal"], types: ["identities"], format: "csv",
    });
    expect(r.ok).toBe(true);
    const res = (r as { result: { encrypted: boolean; counts: Record<string, number> } }).result;
    expect(res.encrypted).toBe(false);
    expect(res.counts.identities).toBe(0);
  });

  it("reads no secrets for a CSV export, so one that fails to read can't block it", async () => {
    const { buildBundle } = await import("@/services/import-export/registry");
    await exportObjects({ vaultIds: ["personal"], types: ["connections"], format: "csv" });
    const gate = vi.mocked(buildBundle).mock.calls[0][4];
    expect(gate({ id: "any" })).toBe(false);
  });

  it("refreshes the key store before export reads it, so a key written over MCP is not silently omitted", async () => {
    expect(keyState.keys).toEqual([]); // not yet loaded, like a fresh MCP session
    const { buildBundle } = await import("@/services/import-export/registry");
    await exportObjects({ vaultIds: ["personal"], types: ["keys"], format: "json", passphrase: "pw" });
    const stores = vi.mocked(buildBundle).mock.calls[0][1];
    expect(stores.keys.map((k) => k.id)).toContain(newKey.id);
  });

  it("refreshes stores before import's duplicate-detection reads them", async () => {
    expect(keyState.keys).toEqual([]);
    const { runImport } = await import("@/services/import-export/registry");
    await importObjects({
      content: JSON.stringify({ version: 1, folders: [], connections: [], identities: [], keys: [], snippets: [], portForwardingRules: [] }),
      vaultId: "personal", dryRun: false,
    });
    const ctx = vi.mocked(runImport).mock.calls[0][1];
    expect(ctx.existingKeys.map((k: { id: string }) => k.id)).toContain(newKey.id);
  });

  it("skips duplicates, as import_objects promises, so references resolve to the existing items", async () => {
    const { runImport } = await import("@/services/import-export/registry");
    await importObjects({
      content: JSON.stringify({ version: 1, folders: [], connections: [], identities: [], keys: [], snippets: [], portForwardingRules: [] }),
      vaultId: "personal", dryRun: false,
    });
    expect(vi.mocked(runImport).mock.calls[0][1].skipDupes).toBe(true);
  });

  it("dry_run reports counts and writes nothing", async () => {
    const { runImport } = await import("@/services/import-export/registry");
    const r = await importObjects({
      content: JSON.stringify({ version: 1, folders: [], connections: [{ _eid: "e1", name: "web" }], identities: [], keys: [], snippets: [], portForwardingRules: [] }),
      vaultId: "personal", dryRun: true,
    });
    expect(r).toEqual({ ok: true, result: { imported: 0, errors: 0, counts: expect.objectContaining({ connections: 1 }), dryRun: true } });
    expect(runImport).not.toHaveBeenCalled();
  });
});
