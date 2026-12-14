// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { BlobPayload } from "@/services/sync";
import { diffVaultStates, secretKeysFor } from "./diff";

const CAPTURED = "2026-12-10T12:00:00.000Z";
const OLD = "2026-12-01T00:00:00.000Z";
const NEW = "2026-12-12T00:00:00.000Z";

const ent = (id: string, extra: Record<string, unknown> = {}, at = OLD) => ({
  id, updated_at: at, clocks: { name: at, port: at }, name: id, ...extra,
});
const payload = (
  files: Record<string, unknown[]>,
  secrets: Record<string, string> = {},
): BlobPayload => ({
  files: Object.fromEntries(Object.entries(files).map(([f, v]) => [f, JSON.stringify(v)])),
  secrets,
  secret_clocks: {},
});
const opts = { capturedAt: CAPTURED, excludedIds: new Set<string>() };
const C = "connections.json";

describe("diffVaultStates", () => {
  it("deleted_since_is_removed", () => {
    const v = payload({ [C]: [ent("a", { vault_id: "v1" })] });
    const c = payload({ [C]: [{ ...ent("a", { vault_id: "v1" }), deleted_at: NEW, updated_at: NEW }] });
    const r = diffVaultStates(v, c, opts);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: "a", type: "connection", file: C, kind: "removed", name: "a", vaultId: "v1" });
  });

  it("edited_field_is_modified_with_changed_fields", () => {
    const v = payload({ [C]: [ent("a", { port: 22 })] });
    const c = payload({ [C]: [ent("a", { port: 2222 }, NEW)] });
    const r = diffVaultStates(v, c, opts);
    expect(r).toHaveLength(1);
    expect(r[0].kind).toBe("modified");
    expect(r[0].changedFields).toEqual(["port"]);
    expect(r[0].before).toMatchObject({ port: 22 });
    expect(r[0].now).toMatchObject({ port: 2222 });
  });

  it("secret_only_change_is_modified", () => {
    const e = ent("a");
    const r = diffVaultStates(
      payload({ [C]: [e] }, { "password:a": "old" }),
      payload({ [C]: [e] }, { "password:a": "new" }),
      opts,
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "modified", changedFields: [], changedSecrets: ["password:a"] });
  });

  it("created_after_capture_is_added", () => {
    const r = diffVaultStates(payload({}), payload({ [C]: [ent("a", {}, NEW)] }), opts);
    expect(r).toHaveLength(1);
    expect(r[0].kind).toBe("added");
  });

  it("absent_from_version_but_older_is_ignored", () => {
    expect(diffVaultStates(payload({}), payload({ [C]: [ent("a")] }), opts)).toEqual([]);
  });

  it("excluded_ids_are_ignored_on_both_sides", () => {
    const v = payload({ [C]: [ent("a"), ent("b")] }, { "password:a": "x" });
    const c = payload({ [C]: [ent("a", { port: 1 }, NEW), ent("c", {}, NEW)] }, { "password:a": "y" });
    const r = diffVaultStates(v, c, { ...opts, excludedIds: new Set(["a", "b", "c"]) });
    expect(r).toEqual([]);
  });

  it("team_vault_rows_are_ignored", () => {
    const isPersonalVault = (id: string | undefined) => id !== "team1";
    const v = payload({ [C]: [ent("moved", { vault_id: "v1" }), ent("t", { vault_id: "team1" }), ent("p")] });
    const c = payload({
      [C]: [ent("moved", { vault_id: "team1" }, NEW), ent("t", { vault_id: "team1", port: 9 }, NEW), ent("p", { port: 9 }, NEW)],
    });
    expect(diffVaultStates(v, c, { ...opts, isPersonalVault }).map((x) => x.id)).toEqual(["p"]);
  });

  it("added_since_compares_instants_not_strings", () => {
    const older = ent("a", {}, "2026-12-10T13:30:00+02:00");
    expect(diffVaultStates(payload({}), payload({ [C]: [older] }), opts)).toEqual([]);
  });

  it("tombstoned_on_both_sides_is_ignored", () => {
    const t = { ...ent("a"), deleted_at: NEW, updated_at: NEW };
    expect(diffVaultStates(payload({ [C]: [t] }), payload({ [C]: [t] }), opts)).toEqual([]);
  });

  it("identical_is_ignored", () => {
    const p = payload({ [C]: [ent("a")] }, { "password:a": "x" });
    expect(diffVaultStates(p, p, opts)).toEqual([]);
  });

  it("lan_group_file_is_ignored", () => {
    const v = payload({});
    const c = payload({ "lan_group.json": [ent("a", {}, NEW)] });
    expect(diffVaultStates(v, c, opts)).toEqual([]);
  });

  it("sorts removed, modified, added then by name", () => {
    const v = payload({ [C]: [ent("m", { port: 1 }), ent("r")] });
    const c = payload({
      [C]: [ent("m", { port: 2 }, NEW), { ...ent("r"), deleted_at: NEW, updated_at: NEW }, ent("z", {}, NEW), ent("y", {}, NEW)],
    });
    expect(diffVaultStates(v, c, opts).map((x) => x.id)).toEqual(["r", "m", "y", "z"]);
  });

  it("diff_of_5000_entities_runs_under_300ms", () => {
    const list = (port: number) => Array.from({ length: 5000 }, (_, i) => ent(`id${i}`, { port: i % 7 === 0 ? port : 22, host: "h" }));
    const secrets = (suffix: string) =>
      Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`password:id${i}`, i % 5 === 0 ? `${suffix}${i}` : `p${i}`]));
    const v = payload({ [C]: list(22) }, secrets("old"));
    const c = payload({ [C]: list(2222) }, secrets("new"));
    const t = performance.now();
    const r = diffVaultStates(v, c, opts);
    expect(performance.now() - t).toBeLessThan(300);
    expect(r.length).toBeGreaterThan(0);
    expect(r.some((x) => x.changedSecrets.length > 0)).toBe(true);
  });
});

describe("secretKeysFor", () => {
  it("matches the second segment", () => {
    expect(secretKeysFor("a", { "password:a": "1", "key:a:private": "2", "password:ab": "3", "x": "4" }).sort()).toEqual([
      "key:a:private",
      "password:a",
    ]);
  });
});
