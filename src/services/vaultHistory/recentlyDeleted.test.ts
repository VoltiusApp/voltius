// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAlive, mergeSecrets, type TimestampedEntity } from "@/services/crdt";
import { mergeBlobPayload, parseEntities, type BlobPayload } from "@/services/sync";
import {
  erasePayload,
  expiredDeletions,
  listRecentlyDeleted,
  purgeExpiredDeletions,
  undeletePayload,
} from "./recentlyDeleted";

const h = vi.hoisted(() => ({ invoke: vi.fn(), scheduleSync: vi.fn(), reload: vi.fn(), state: null as unknown }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/sync")>()),
  scheduleSync: h.scheduleSync,
  reloadAllStores: h.reload,
}));

const NOW = new Date("2026-12-14T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const OLD = "2026-10-01T00:00:00.000Z";
const C = "connections.json";
const I = "identities.json";
const K = "ssh_keys.json";
const F = "folders.json";

type Row = TimestampedEntity & Record<string, unknown>;
const row = (id: string, extra: Record<string, unknown> = {}): Row => ({
  id, updated_at: OLD, clocks: { name: OLD }, name: id, vault_id: "personal", ...extra,
});
const dead = (e: Row, at: string): Row => ({ ...e, deleted_at: at, updated_at: at, clocks: { ...e.clocks, __deleted__: at } });
const payload = (files: Record<string, Row[]>, secrets: Record<string, string> = {}, secret_clocks: Record<string, string> = {}): BlobPayload => ({
  files: Object.fromEntries(Object.entries(files).map(([f, v]) => [f, JSON.stringify(v)])),
  secrets,
  secret_clocks,
});
const find = (p: BlobPayload, id: string, file = C) => parseEntities(p.files[file]).find((e) => e.id === id) as Row | undefined;
const personal = (v?: string) => !v || v === "personal";
const opts = { now: NOW, isPersonalVault: personal };

describe("listRecentlyDeleted", () => {
  it("lists tombstones from the last 30 days, newest first", () => {
    const state = payload({ [C]: [
      dead(row("month"), ago(29 * DAY)),
      dead(row("hour"), ago(HOUR)),
      dead(row("old"), ago(31 * DAY)),
    ] });
    expect(listRecentlyDeleted(state, opts).map((i) => i.id)).toEqual(["hour", "month"]);
  });

  it("skips team vaults, plugins, live rows and bare tombstones", () => {
    const at = ago(HOUR);
    const bare = { id: "bare", vault_id: "personal", updated_at: at, deleted_at: at, clocks: { __deleted__: at } } as Row;
    const state = payload({
      [C]: [dead(row("team", { vault_id: "team-1" }), at), row("live"), bare],
      "synced_plugins.json": [dead(row("plugin"), at)],
    });
    expect(listRecentlyDeleted(state, opts)).toEqual([]);
  });

  it("names a host without a name by its address", () => {
    const state = payload({ [C]: [dead(row("h", { name: "", host: "10.0.0.2" }), ago(HOUR))] });
    expect(listRecentlyDeleted(state, opts)[0]).toMatchObject({ id: "h", name: "10.0.0.2", type: "connection", kind: "removed" });
  });

  it("parses Rust and JS timestamps", () => {
    const state = payload({ [C]: [dead(row("rust"), "2026-12-10T14:54:03.123456789+00:00")] });
    expect(listRecentlyDeleted(state, opts).map((i) => i.deletedAt)).toEqual(["2026-12-10T14:54:03.123456789+00:00"]);
  });

  it("a host brings back its deleted key, identity, jump host and folder, transitively", () => {
    const at = ago(HOUR);
    const state = payload({
      [C]: [
        dead(row("host", { identity_id: "id", folder_id: "dir", jump_hosts: [{ connection_id: "jump" }] }), at),
        dead(row("jump", { key_id: "live-key" }), at),
      ],
      [I]: [dead(row("id", { key_id: "key" }), at)],
      [K]: [dead(row("key"), at), row("live-key")],
      [F]: [dead(row("dir"), at)],
    }, { "key:key:private": "pk", "key:live-key:private": "pk2" });
    const host = listRecentlyDeleted(state, opts).find((i) => i.id === "host")!;
    expect(host.dependencies.map((d) => d.id).sort()).toEqual(["dir", "id", "jump", "key"]);
    expect(host.dependencies.find((d) => d.id === "key")).toMatchObject({ file: K, type: "key" });
  });

  it("a key without its private secret is flagged and dropped from others' dependencies", () => {
    const at = ago(HOUR);
    const state = payload({ [C]: [dead(row("host", { key_id: "key" }), at)], [K]: [dead(row("key"), at)] });
    const items = listRecentlyDeleted(state, opts);
    expect(items.find((i) => i.id === "key")!.missingSecret).toBe(true);
    expect(items.find((i) => i.id === "host")).toMatchObject({ missingSecret: false, dependencies: [] });
  });
});

describe("undeletePayload", () => {
  it("keeps the id, revives the row and its secrets, and wins a merge over the tombstone", () => {
    const state = payload({ [K]: [dead(row("key"), ago(HOUR))] }, { "key:key:private": "pk" }, { "key:key:private": OLD });
    const merged = mergeBlobPayload(state, undeletePayload(state, [{ file: K, id: "key" }], NOW)).payload;
    const key = find(merged, "key", K)!;
    expect(isAlive(key)).toBe(true);
    expect(key).toMatchObject({ id: "key", name: "key", vault_id: "personal" });
    expect(merged.secrets["key:key:private"]).toBe("pk");
  });

  it("a tombstone stamped in the future still loses", () => {
    const future = new Date(NOW.getTime() + HOUR).toISOString();
    const state = payload({ [C]: [dead(row("host", { clocks: { name: future } }), future)] });
    const merged = mergeBlobPayload(state, undeletePayload(state, [{ file: C, id: "host" }], NOW)).payload;
    expect(isAlive(find(merged, "host")!)).toBe(true);
  });
});

describe("erase", () => {
  const at = ago(40 * DAY);
  const state = () => payload(
    { [K]: [dead(row("key"), at)], [C]: [dead(row("host"), ago(HOUR))] },
    { "key:key:private": "pk", "key:key:public": "pub", "password:host": "pw" },
    { "key:key:private": OLD, "key:key:public": OLD, "password:host": OLD },
  );

  it("erasePayload removes the secrets and stamps deletion clocks that win a merge", () => {
    const s = state();
    const erased = erasePayload(s, ["key"], NOW);
    const merged = mergeSecrets(s.secrets, s.secret_clocks!, erased.secrets, erased.secret_clocks!);
    expect(merged.secrets).toEqual({ "password:host": "pw" });
    expect(Date.parse(merged.clocks["key:key:private"])).toBe(Date.parse(at) + 1);
    expect(erased.files).toEqual(s.files);
  });

  it("an erase loses to a recovery another device made after the deletion", () => {
    const s = state();
    const erased = erasePayload(s, ["key"], NOW);
    const recovered = { "key:key:private": "pk" };
    const merged = mergeSecrets(erased.secrets, erased.secret_clocks!, recovered, { "key:key:private": ago(37 * DAY) });
    expect(merged.secrets["key:key:private"]).toBe("pk");
  });

  it("erasePayload leaves an item that is alive again untouched", () => {
    const s = payload({ [K]: [row("key")] }, { "key:key:private": "pk" }, { "key:key:private": OLD });
    const erased = erasePayload(s, ["key"], NOW);
    expect(erased.secrets["key:key:private"]).toBe("pk");
    expect(erased.secret_clocks!["erased:key"]).toBeUndefined();
  });

  it("erased items are not listed; a later deletion lists them again", () => {
    const s = state();
    const erased = mergeBlobPayload(s, erasePayload(s, ["host"], NOW)).payload;
    expect(listRecentlyDeleted(erased, opts).map((i) => i.id)).toEqual([]);
    const later = new Date(NOW.getTime() + DAY);
    const again = { ...erased, files: { ...erased.files, [C]: JSON.stringify([dead(row("host"), later.toISOString())]) } };
    expect(listRecentlyDeleted(again, { ...opts, now: later }).map((i) => i.id)).toEqual(["host"]);
  });

  it("expiredDeletions picks only personal tombstones older than 30 days that still hold a secret", () => {
    const old = ago(40 * DAY);
    const s = payload({
      [K]: [dead(row("key"), old), dead(row("team", { vault_id: "team-1" }), old), dead(row("bare-old"), old), row("live")],
      [C]: [dead(row("recent"), ago(29 * DAY))],
    }, { "key:key:private": "pk", "key:team:private": "t", "key:live:private": "l", "password:recent": "pw" });
    expect(expiredDeletions(s, opts)).toEqual(["key"]);
  });
});

describe("purgeExpiredDeletions", () => {
  beforeEach(() => {
    h.invoke.mockReset();
    h.scheduleSync.mockReset();
    h.invoke.mockImplementation(async (cmd: string) => (cmd === "state_export_raw" ? h.state : cmd === "state_import" ? true : undefined));
  });

  it("writes nothing when nothing expired", async () => {
    h.state = payload({ [C]: [dead(row("recent"), ago(HOUR))] }, { "password:recent": "pw" });
    expect(await purgeExpiredDeletions(personal, NOW)).toBe(0);
    expect(h.invoke).not.toHaveBeenCalledWith("state_import", expect.anything());
    expect(h.scheduleSync).not.toHaveBeenCalled();
  });

  it("erases expired secrets and schedules a sync", async () => {
    h.state = payload({ [K]: [dead(row("key"), ago(40 * DAY))] }, { "key:key:private": "pk" }, { "key:key:private": OLD });
    expect(await purgeExpiredDeletions(personal, NOW)).toBe(1);
    const imported = h.invoke.mock.calls.find(([cmd]) => cmd === "state_import")?.[1] as { secrets: Record<string, string> } | undefined;
    expect(imported?.secrets).toEqual({});
    expect(h.scheduleSync).toHaveBeenCalled();
  });
});
