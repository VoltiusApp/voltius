// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAlive, type TimestampedEntity } from "@/services/crdt";
import { mergeBlobPayload, parseEntities, type BlobPayload } from "@/services/sync";
import { useHistoryStore } from "@/stores/historyStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { diffVaultStates } from "./diff";
import { applyRestore, RestoreNotPushedError, restoreAll, restoreItems, restoreWholeVault, SyncPausedError } from "./restore";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  push: vi.fn(),
  scheduleSync: vi.fn(),
  syncInBackground: vi.fn(),
  reload: vi.fn(),
  pull: vi.fn(),
  calls: [] as string[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/sync")>()),
  push: h.push,
  scheduleSync: h.scheduleSync,
  syncInBackground: h.syncInBackground,
  reloadAllStores: h.reload,
  pullOtherDevices: h.pull,
}));

const OLD = "2026-12-01T00:00:00.000Z";
const CAPTURED = "2026-12-10T12:00:00.000Z";
const NEW = "2026-12-12T00:00:00.000Z";
const AT = "2026-12-13T09:00:00.000Z";
const C = "connections.json";
const opts = { capturedAt: CAPTURED, excludedIds: new Set<string>() };

const ent = (id: string, extra: Record<string, unknown> = {}, at = OLD) => ({
  id, updated_at: at, clocks: { name: at, port: at }, name: id, port: 22, ...extra,
});
const dead = (e: TimestampedEntity, at = NEW) => ({ ...e, deleted_at: at, updated_at: at, clocks: { ...e.clocks, __deleted__: at } });
const payload = (
  files: Record<string, unknown[]>,
  secrets: Record<string, string> = {},
  secret_clocks: Record<string, string> = {},
): BlobPayload => ({
  files: Object.fromEntries(Object.entries(files).map(([f, v]) => [f, JSON.stringify(v)])),
  secrets,
  secret_clocks,
});
const find = (p: BlobPayload, id: string, file = C) =>
  parseEntities(p.files[file]).find((e) => e.id === id) as (TimestampedEntity & Record<string, unknown>) | undefined;

describe("restoreItems / restoreAll", () => {
  it("putting a tombstone back keeps its secrets", () => {
    const deleted = payload({ [C]: [dead(ent("a"))] }, { "password:a": "pw" }, { "password:a": OLD });
    const live = payload({ [C]: [ent("a", {}, AT)] }, { "password:a": "pw" }, { "password:a": AT });
    const next = restoreItems(deleted, live, [{ file: C, id: "a" }], AT);
    expect(isAlive(find(next, "a")!)).toBe(false);
    expect(next.secrets["password:a"]).toBe("pw");
  });

  it("restore_item_revives_a_removed_connection_with_its_password", () => {
    const v = payload({ [C]: [ent("a", { host: "h" })] }, { "password:a": "pw" }, { "password:a": OLD });
    const c = payload({ [C]: [dead(ent("a", { host: "h" }))] }, {}, { "password:a": NEW });
    const next = restoreItems(v, c, diffVaultStates(v, c, opts), AT);
    expect(isAlive(find(next, "a")!)).toBe(true);
    expect(find(next, "a")).toMatchObject({ host: "h", name: "a" });
    expect(next.secrets["password:a"]).toBe("pw");
    const elsewhere = mergeBlobPayload(c, next).payload;
    expect(isAlive(find(elsewhere, "a")!)).toBe(true);
    expect(elsewhere.secrets["password:a"]).toBe("pw");
  });

  it("restore_item_reverts_a_modified_field_and_secret", () => {
    const v = payload({ [C]: [ent("a")] }, { "password:a": "old" }, { "password:a": OLD });
    const now = { ...ent("a", { port: 2222, tag: "x" }, NEW), clocks: { name: NEW, port: NEW, tag: NEW } };
    const c = payload({ [C]: [now] }, { "password:a": "new" }, { "password:a": NEW });
    const next = restoreItems(v, c, diffVaultStates(v, c, opts), AT);
    for (const p of [next, mergeBlobPayload(c, next).payload]) {
      expect(find(p, "a")!.port).toBe(22);
      expect("tag" in find(p, "a")!).toBe(false);
      expect(p.secrets["password:a"]).toBe("old");
    }
  });

  it("restore_all_tombstones_added_since_only", () => {
    const v = payload({ [C]: [ent("keep")] });
    const c = payload(
      { [C]: [ent("keep"), ent("n", {}, NEW), ent("o")] },
      { "password:n": "s", "password:o": "t" },
      { "password:n": NEW, "password:o": OLD },
    );
    const next = restoreAll(v, c, opts, AT);
    expect(isAlive(find(next, "n")!)).toBe(false);
    expect("password:n" in next.secrets).toBe(false);
    expect(next.secret_clocks!["password:n"]).toBe(AT);
    expect(find(next, "o")).toEqual(find(c, "o"));
    expect(find(next, "keep")).toEqual(find(c, "keep"));
    expect(next.secrets["password:o"]).toBe("t");
    expect(next.secret_clocks!["password:o"]).toBe(OLD);
  });

  it("restore_all_leaves_ignored_objects_alive", () => {
    const v = payload({ [C]: [ent("x"), ent("t", { vault_id: "team1" })] });
    const c = payload({
      [C]: [dead(ent("x")), ent("xn", {}, NEW), ent("o"), dead(ent("t", { vault_id: "team1" })), ent("tn", { vault_id: "team1" }, NEW)],
    });
    const next = restoreAll(v, c, { ...opts, excludedIds: new Set(["x", "xn"]), isPersonalVault: (id) => id !== "team1" }, AT);
    expect(next.files[C]).toBe(c.files[C]);
  });

  it("restored_entities_carry_the_new_timestamp_in_every_clock", () => {
    const v = payload({ [C]: [ent("r"), ent("m")] }, { "password:r": "pw", "password:m": "a" }, { "password:r": OLD, "password:m": OLD });
    const extra = { ...ent("m", { port: 1, legacy: true }, NEW), clocks: { name: NEW, port: NEW, legacy: NEW } };
    const c = payload({ [C]: [dead(ent("r")), extra, ent("n", {}, NEW)] }, { "password:m": "b" }, { "password:r": NEW, "password:m": NEW });
    const next = restoreAll(v, c, opts, AT);
    for (const id of ["r", "m", "n"]) {
      const e = find(next, id)!;
      expect(e.updated_at).toBe(AT);
      if (id !== "n") {
        const fields = id === "m" ? ["legacy", "name", "port"] : ["name", "port"];
        expect(Object.keys(e.clocks).sort()).toEqual(["__deleted__", ...fields]);
        expect(Object.values(e.clocks).every((t) => t === AT)).toBe(true);
        expect(e.deleted_at).toBeUndefined();
      } else {
        expect(e.clocks.__deleted__).toBe(AT);
      }
    }
    expect(next.secret_clocks).toMatchObject({ "password:r": AT, "password:m": AT });
  });
});

describe("applyRestore / restoreWholeVault", () => {
  let local: BlobPayload;

  beforeEach(() => {
    h.calls.length = 0;
    useHistoryStore.getState().clear();
    useSyncPrefsStore.setState({ paused: false });
    local = payload({ [C]: [dead(ent("a"))] }, {}, { "password:a": NEW });
    h.invoke.mockReset().mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      h.calls.push(cmd);
      if (cmd === "state_export_raw") return structuredClone(local);
      if (cmd === "state_import") {
        local = { files: args!.files, secrets: args!.secrets, secret_clocks: args!.secretClocks } as BlobPayload;
        return true;
      }
      return null;
    });
    h.push.mockReset().mockImplementation(async (o?: { snapshotBefore?: boolean }) => {
      h.calls.push(o?.snapshotBefore ? "push:snapshot" : "push");
    });
    h.scheduleSync.mockReset().mockImplementation(() => { h.calls.push("scheduleSync"); });
    h.syncInBackground.mockReset().mockImplementation(async (force?: boolean) => { h.calls.push(`syncInBackground:${force}`); });
    h.reload.mockReset().mockImplementation(async () => { h.calls.push("reload"); });
    h.pull.mockReset().mockImplementation(async () => { h.calls.push("pull"); return false; });
  });

  afterEach(() => {
    vi.useRealTimers();
    useSyncPrefsStore.setState({ paused: false });
  });

  const version = payload({ [C]: [ent("a")] }, { "password:a": "pw" }, { "password:a": OLD });
  const restored = () => restoreItems(version, local, diffVaultStates(version, local, opts), AT);
  const withoutReads = () => h.calls.filter((c) => c !== "state_export_raw");

  it("restore_all_stops_before_import_when_first_push_fails", async () => {
    h.push.mockRejectedValueOnce(new Error("offline"));
    await expect(restoreWholeVault(version, opts)).rejects.toThrow("offline");
    expect(h.calls).not.toContain("state_import");
    expect(h.calls).not.toContain("reload");
  });

  it("restore_all_pulls_first_and_pushes_with_snapshot_before_last", async () => {
    await restoreWholeVault(version, opts);
    expect(withoutReads()).toEqual(["pull", "push", "state_import", "reload", "push:snapshot"]);
    expect(isAlive(find(local, "a")!)).toBe(true);
  });

  it("restore_all_reverts_an_edit_merged_from_another_device_by_its_pull", async () => {
    h.pull.mockImplementation(async () => {
      h.calls.push("pull");
      local = payload({ [C]: [dead(ent("a")), ent("remote", {}, NEW)] }, {}, { "password:a": NEW });
      return true;
    });
    await restoreWholeVault(version, opts);
    expect(isAlive(find(local, "a")!)).toBe(true);
    expect(isAlive(find(local, "remote")!)).toBe(false);
  });

  it("restore_all_refuses_while_sync_is_paused", async () => {
    useSyncPrefsStore.setState({ paused: true });
    const run = restoreWholeVault(version, opts);
    await expect(run).rejects.toBeInstanceOf(SyncPausedError);
    await expect(run).rejects.toThrow("Sync is paused. Resume sync to restore the whole vault.");
    expect(h.calls).toEqual([]);
    expect(h.push).not.toHaveBeenCalled();
    expect(isAlive(find(local, "a")!)).toBe(false);
  });

  it("restore_all_reports_a_failed_snapshot_push_as_not_pushed", async () => {
    h.push.mockImplementationOnce(async () => {}).mockRejectedValueOnce(new Error("offline"));
    const run = restoreWholeVault(version, opts);
    await expect(run).rejects.toBeInstanceOf(RestoreNotPushedError);
    expect(isAlive(find(local, "a")!)).toBe(true);
    expect(h.calls).toContain("syncInBackground:true");
  });

  it("apply_item_records_an_undoable_history_entry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await applyRestore(restored(), "Recover a");
    expect(isAlive(find(local, "a")!)).toBe(true);
    expect(local.secrets["password:a"]).toBe("pw");
    expect(h.calls).toContain("scheduleSync");
    expect(h.syncInBackground).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.pull).not.toHaveBeenCalled();
    expect(useHistoryStore.getState().past.map((e) => e.label)).toEqual(["Recover a"]);

    vi.setSystemTime(new Date("2026-12-13T10:00:00.000Z"));
    await useHistoryStore.getState().undo();
    expect(isAlive(find(local, "a")!)).toBe(false);
    expect("password:a" in local.secrets).toBe(false);
    expect(find(local, "a")!.clocks.__deleted__).toBe("2026-12-13T10:00:00.000Z");

    vi.setSystemTime(new Date("2026-12-13T11:00:00.000Z"));
    await useHistoryStore.getState().redo();
    expect(isAlive(find(local, "a")!)).toBe(true);
    expect(local.secrets["password:a"]).toBe("pw");
    expect(local.secret_clocks!["password:a"]).toBe("2026-12-13T11:00:00.000Z");
  });
});
