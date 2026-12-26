// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));

import { ENTITY_FILES, mergeRemotePayload, replaceWithPayloads, type BlobPayload } from "./sync";
import { mergeIntoLocal } from "./vaultHistory/restore";

type Files = Record<string, string>;
type Row = { id: string; name: string; updated_at: string; clocks: Record<string, string>; deleted_at?: string };

const FILE = "connections.json";
const OLD = "2026-01-01T00:00:00.000Z";
const NEW = "2026-02-01T00:00:00.000Z";
const row = (id: string, name: string, at = OLD): Row => ({ id, name, updated_at: at, clocks: { name: at } });
const files = (rows: Row[]): Files => ({ ...Object.fromEntries(ENTITY_FILES.map((f) => [f, "[]"])), [FILE]: JSON.stringify(rows) });
const remote: BlobPayload = { files: files([row("remote", "Remote")]), secrets: {}, secret_clocks: {} };

let disk: Files;
/** Runs after each read of local state, before the merge writes: the user editing during a sync. */
let duringMerge: () => void;
let imports: Array<{ expectedRevision: string | null }>;

const rows = (): Row[] => JSON.parse(disk[FILE]);
const names = () => Object.fromEntries(rows().map((r) => [r.id, r.deleted_at ? "deleted" : r.name]));
const once = (edit: () => void) => {
  duringMerge = () => { duringMerge = () => {}; edit(); };
};

// Keeps the contract of `state_export_raw` and `state_import` in src-tauri/src/commands/sync.rs.
beforeEach(() => {
  disk = files([row("local", "Local")]);
  duringMerge = () => {};
  imports = [];
  h.invoke.mockReset().mockImplementation(async (cmd: string, args?: { files: Files; expectedRevision: string | null }) => {
    if (cmd === "state_export_raw") {
      const state = { files: { ...disk }, secrets: {}, secret_clocks: {}, revision: JSON.stringify(disk) };
      duringMerge();
      return state;
    }
    if (cmd === "state_import") {
      imports.push(args!);
      const stale = args!.expectedRevision != null && args!.expectedRevision !== JSON.stringify(disk);
      if (!stale) disk = { ...args!.files };
      return !stale;
    }
    return cmd.endsWith("_list") ? [] : null;
  });
});

afterEach(() => { vi.useRealTimers(); });

const EDITS: Array<[string, () => void, Record<string, string>]> = [
  ["an edit", () => { disk = files([row("local", "Renamed", NEW)]); }, { local: "Renamed" }],
  ["a new host", () => { disk = files([...rows(), row("added", "Added", NEW)]); }, { local: "Local", added: "Added" }],
  ["a deletion", () => {
    disk = files([{ ...row("local", "Local"), deleted_at: NEW, updated_at: NEW, clocks: { name: OLD, __deleted__: NEW } }]);
  }, { local: "deleted" }],
];

test.each(EDITS)("%s made while a sync merges survives next to what the sync brought", async (_, edit, expected) => {
  once(edit);
  expect(await mergeRemotePayload("device", remote)).toBe(true);
  expect(names()).toEqual({ ...expected, remote: "Remote" });
});

test.each(EDITS)("%s made while a restore merges survives, and the result reports it", async (_, edit, expected) => {
  once(edit);
  const { before, after } = await mergeIntoLocal(remote);
  expect(names()).toEqual({ ...expected, remote: "Remote" });
  expect(JSON.parse(before.files[FILE]).map((r: Row) => r.id)).toEqual(Object.keys(expected));
  expect(JSON.parse(after.files[FILE])).toEqual(rows());
});

test("a merge outlasts an import that saves its hosts one by one", async () => {
  vi.useFakeTimers();
  const importEnds = Date.now() + 10_000;
  let edits = 0;
  duringMerge = () => { if (Date.now() < importEnds) disk = files([row("local", `Edit ${++edits}`, NEW)]); };
  const merging = mergeRemotePayload("device", remote);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await merging).toBe(true);
  expect(edits).toBeGreaterThan(10);
  expect(names()).toEqual({ local: `Edit ${edits}`, remote: "Remote" });
});

test("a merge that never finds local state at rest gives up without overwriting it", async () => {
  vi.useFakeTimers();
  let edits = 0;
  duringMerge = () => { disk = files([row("local", `Edit ${++edits}`, NEW)]); };
  const merging = expect(mergeRemotePayload("device", remote)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(60_000);
  await merging;
  expect(names()).toEqual({ local: `Edit ${edits}` });
});

test("a sign-in that discards local state does not wait for it to be at rest", async () => {
  await replaceWithPayloads([["device", remote]]);
  expect(imports.map((i) => i.expectedRevision)).toEqual([null]);
  expect(names()).toEqual({ remote: "Remote" });
});
