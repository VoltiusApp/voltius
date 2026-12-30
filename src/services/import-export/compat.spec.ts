// @vitest-environment jsdom
// fixtures/ holds what each release's own exporter wrote (docs/import-export-compatibility.md).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compareVersions } from "@/plugins/version";
import { CONNECTION_SECRET_FIELDS, CONNECTION_SECRET_KEYS, identityTotpKey } from "@/services/teamVaultSecretKeys";
import type { ImportStores, LinkKind, UnresolvedLink } from "./context";
import { newImportCtx } from "./context";
import { decryptText, fromJSON, toJSON } from "./formats";
import { buildBundle, runImport } from "./registry";
import { FIXTURE_EXPORTS, FIXTURE_PASSWORD, FIXTURE_SECRETS, exportFixture } from "./fixtures/vault";

const stored = new Map<string, string>();
vi.mock("@/services/vault", () => ({
  getSecret: vi.fn(async (key: string) => FIXTURE_SECRETS[key] ?? null),
  storeSecret: vi.fn(async (key: string, value: string) => { stored.set(key, value); }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
beforeEach(() => stored.clear());

const files = import.meta.glob("./fixtures/*.json", { eager: true, query: "?raw", import: "default" }) as Record<string, string>;
const fileName = (path: string) => path.slice("./fixtures/".length, -".json".length);
const tagOf = (name: string) => name.replace(/-(hosts|encrypted)$/, "");
const atLeast = (tag: string, since: string) => compareVersions(tag.slice(1), since.slice(1)) >= 0;
const between = (tag: string, from: string, until: string) => atLeast(tag, from) && !atLeast(tag, until);
const fixtures = Object.keys(files).map(fileName).sort((a, b) => compareVersions(tagOf(a).slice(1), tagOf(b).slice(1)) || a.localeCompare(b));
const releases = [...new Set(fixtures.map(tagOf))];

// v0.9.0 to v0.15.x wrote snippet calls as raw ids; the import refuses such a snippet
// rather than save it without the call, which could run half of what it should.
const rejectedSnippets = (tag: string) => (between(tag, "v0.9.0", "v0.16.0") ? ["release"] : []);
// v0.16.0 to v0.42.x wrote pre/post-connect snippets as raw ids, which can't be mapped.
const lostLinks = (tag: string): UnresolvedLink[] =>
  between(tag, "v0.16.0", "v0.43.0") ? [{ item: "app", kind: "snippet" }, { item: "app", kind: "snippet" }] : [];

type Rec = Record<string, unknown> & { name?: string };
const COLLECTIONS = ["folders", "keys", "identities", "snippets", "connections", "portForwardingRules"] as const;
type Collection = (typeof COLLECTIONS)[number];

async function importFixture(name: string) {
  const raw = files[`./fixtures/${name}.json`];
  return importText(name.endsWith("-encrypted") ? await decryptText(raw, FIXTURE_PASSWORD) : raw);
}

async function importText(text: string) {
  const bundle = fromJSON(text);
  const saved = new Map<string, Rec>();
  const save = async (data: Rec) => { saved.set(data.name!, data); return { ...data, id: `new-${data.name}` }; };
  const stores: ImportStores = {
    saveFolder: save, saveSnippetFolder: save, saveKey: save, saveIdentity: save, saveConnection: save, createSnippet: save, createPfRule: save,
    updateSnippet: async (id: string, data: Rec) => { saved.set(id.slice("new-".length), data); },
  } as unknown as ImportStores;
  const ctx = newImportCtx({
    vault_id: "personal", tag: "", skipDupes: false,
    existingConnections: [], existingKeys: [], existingIdentities: [], existingSnippets: [], existingPfRules: [], existingFolders: [],
    stores,
  });
  const result = await runImport(bundle, ctx);
  return { bundle, ctx, result, saved };
}

// Links in a file and where the import puts them. A raw id counts as a link the file holds.
const LINKS: Record<Collection, [refs: string[], field: string, kind: LinkKind][]> = {
  folders: [[["parent_folder_eid"], "parent_folder_id", "folder"]],
  keys: [[["_folder_eid"], "folder_id", "folder"]],
  identities: [[["_key_eid"], "key_id", "key"], [["_folder_eid"], "folder_id", "folder"]],
  snippets: [[["_folder_eid"], "folder_id", "folder"]],
  connections: [
    [["_key_eid", "key_id"], "key_id", "key"], [["_identity_eid"], "identity_id", "identity"], [["_folder_eid"], "folder_id", "folder"],
    [["_pre_snippet_eid", "pre_snippet_id"], "pre_snippet_id", "snippet"], [["_post_snippet_eid", "post_snippet_id"], "post_snippet_id", "snippet"],
  ],
  portForwardingRules: [[["_folder_eid"], "folder_id", "folder"]],
};
const NOT_PLAIN = new Set(["_eid", "content", "steps", "targets", "jump_hosts", "_connection_eids", "connection_ids", "password", "private_key",
  "public_key", "passphrase", "totp", ...CONNECTION_SECRET_FIELDS, ...Object.values(LINKS).flatMap((links) => links.flatMap(([refs]) => refs))]);

// Where each secret a file carries is stored for the imported object.
const secretKeys = (collection: Collection, id: string): Record<string, string> => {
  if (collection === "connections") return Object.fromEntries(CONNECTION_SECRET_FIELDS.map((f) => [f, CONNECTION_SECRET_KEYS[f](id)]));
  if (collection === "keys") return { private_key: `key:${id}:private`, public_key: `key:${id}:public`, passphrase: `key:${id}:passphrase` };
  if (collection === "identities") return { password: `identity:${id}:password`, totp: identityTotpKey(id) };
  return {};
};

/** Everything the file holds that didn't arrive, and every link it couldn't restore. */
function auditImport(bundle: Rec, saved: Map<string, Rec>) {
  const missing: string[] = [];
  const lost: UnresolvedLink[] = [];
  // Restored means pointing at an object this import created; a raw id copied over points nowhere.
  const expectLink = (item: string, kind: LinkKind, linked: unknown) => { if (!String(linked ?? "").startsWith("new-")) lost.push({ item, kind }); };
  for (const collection of COLLECTIONS) {
    for (const record of (bundle[collection] as Rec[] | undefined) ?? []) {
      const name = record.name!;
      const copy = saved.get(name);
      if (!copy) { missing.push(`${collection}/${name}`); continue; }
      for (const [field, value] of Object.entries(record)) {
        if (!NOT_PLAIN.has(field) && JSON.stringify(copy[field]) !== JSON.stringify(value)) missing.push(`${name}.${field}`);
      }
      for (const [field, key] of Object.entries(secretKeys(collection, `new-${name}`))) {
        if (record[field] && stored.get(key) !== record[field]) missing.push(`${name}.${field} (secret)`);
      }
      for (const [refs, field, kind] of LINKS[collection]) {
        if (refs.some((ref) => record[ref])) expectLink(name, kind, copy[field]);
      }
      const hostsOf = (o: Rec, field: string) => ((o[field] ?? (o.targets as Rec | undefined)?.[field]) as string[] | undefined) ?? [];
      const linked = hostsOf(copy, "connection_ids").filter((id) => id.startsWith("new-"));
      if (linked.length < hostsOf(record, "_connection_eids").length) lost.push({ item: name, kind: "connection" });
      const tagsOf = (o: Rec) => JSON.stringify(((o.targets as Rec | undefined)?.tags as Rec[] | undefined)?.map((t) => t.tag));
      if (tagsOf(copy) !== tagsOf(record)) missing.push(`${name}.targets.tags`);
      for (const [i, hop] of ((record.jump_hosts as Rec[] | undefined) ?? []).entries()) {
        const copied = (copy.jump_hosts as Rec[] | undefined)?.[i];
        for (const field of ["host", "port", "username"]) if (copied?.[field] !== hop[field]) missing.push(`${name}.jump_hosts.${field}`);
        if (hop._connection_eid) expectLink(name, "connection", copied?.connection_id);
        if (hop._identity_eid || hop.identity_id) expectLink(name, "identity", copied?.identity_id);
      }
      if (collection === "snippets") {
        const scripts = (s: Rec) => ((s.steps as Rec[] | undefined) ?? [{ kind: "script", content: s.content }]).filter((st) => st.kind === "script");
        if (JSON.stringify(scripts(copy)) !== JSON.stringify(scripts(record))) missing.push(`${name}.steps`);
        const calls = ((record.steps as Rec[] | undefined) ?? []).filter((st) => st.kind === "snippet");
        const copiedCalls = ((copy.steps as Rec[] | undefined) ?? []).filter((st) => st.kind === "snippet" && st.snippet_id);
        if (copiedCalls.length < calls.length) missing.push(`${name}.steps (calls)`);
      }
    }
  }
  return { missing, lost };
}

const byItem = (links: UnresolvedLink[]) => [...links].sort((a, b) => `${a.item}${a.kind}`.localeCompare(`${b.item}${b.kind}`));

it("has fixtures from the first release on, each with its hosts-only export", () => {
  expect(releases[0]).toBe("v0.1.40");
  for (const tag of releases) expect(fixtures).toContain(`${tag}-hosts`);
});

for (const name of fixtures) describe(`a backup written by ${name}`, () => {
  const tag = tagOf(name);
  const rejected = name.endsWith("-hosts") ? [] : rejectedSnippets(tag);

  it("imports every object it holds", async () => {
    const { bundle, result } = await importFixture(name);
    const total = COLLECTIONS.reduce((n, c) => n + (((bundle as unknown as Rec)[c] as unknown[] | undefined)?.length ?? 0), 0);
    expect(result).toEqual({ imported: total - rejected.length, errors: rejected.length });
  });

  it("keeps every field and secret, and reports exactly the links it couldn't restore", async () => {
    const { bundle, ctx, saved } = await importFixture(name);
    const { missing, lost } = auditImport(bundle as unknown as Rec, saved);
    expect(missing).toEqual(rejected.map((s) => `snippets/${s}`));
    expect(byItem(ctx.unresolved)).toEqual(byItem(lost));
    if (!name.endsWith("-hosts")) expect(byItem(lost)).toEqual(byItem(lostLinks(tag)));
  });
});

it("imports a backup from a newer schema like today's, without what that schema added", async () => {
  const latest = files[`./fixtures/${releases[releases.length - 1]}.json`];
  const current = JSON.parse(latest) as Rec;
  const newer = {
    ...current, version: 2, futureCollection: [{ name: "future" }],
    connections: (current.connections as Rec[]).map((c) => ({ ...c, future_field: true })),
  };
  const today = await importText(latest);
  const future = await importText(JSON.stringify(newer));
  expect(future.bundle.newer_schema).toBe(2);
  expect(future.result).toEqual(today.result);
  expect(byItem(future.ctx.unresolved)).toEqual(byItem(today.ctx.unresolved));
  expect([...future.saved.keys()].sort()).toEqual([...today.saved.keys()].sort());
});

// A change to this snapshot is a format change: the release that ships it needs a fixture.
it("writes the export shape the fixtures were last checked against", async () => {
  const shapes = await Promise.all(Object.entries(FIXTURE_EXPORTS).map(async ([suffix, options]) => {
    const bundle = JSON.parse(toJSON(await exportFixture(buildBundle, options) as never)) as Record<string, unknown>;
    return [suffix || "full", Object.fromEntries(Object.entries(bundle).map(([key, value]) => [key,
      Array.isArray(value) ? [...new Set(value.flatMap((item) => Object.keys(item as object)))].sort() : typeof value]))];
  }));
  expect(Object.fromEntries(shapes)).toMatchSnapshot();
});
