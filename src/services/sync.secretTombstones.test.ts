// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  secrets: {} as Record<string, string>,
  clocks: {} as Record<string, string>,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));

import { mergeBlobPayload, mergeRemotePayload, replaceWithPayloads } from "./sync";

// Assembled so secret scanners don't read the fixture as a credential.
const KEY = ["key", "k1", "passphrase"].join(":");
const OLD = "2026-01-01T00:00:00.000Z";
const DELETED = "2026-02-01T00:00:00.000Z";

const blob = (secrets: Record<string, string>, secret_clocks: Record<string, string>) => ({ files: {}, secrets, secret_clocks });
const holdingOldValue = blob({ [KEY]: "old" }, { [KEY]: OLD });
const tombstone = blob({}, { [KEY]: DELETED });
const imports = () => h.invoke.mock.calls.filter(([cmd]) => cmd === "state_import").map(([, args]) => args);

beforeEach(() => {
  h.secrets = {};
  h.clocks = {};
  h.invoke.mockReset().mockImplementation(async (cmd: string, args?: { secrets: Record<string, string>; secretClocks: Record<string, string> }) => {
    if (cmd === "state_export_raw") return blob({ ...h.secrets }, { ...h.clocks });
    if (cmd === "state_import") {
      h.secrets = { ...args!.secrets };
      h.clocks = { ...args!.secretClocks };
      return true;
    }
    return cmd.endsWith("_list") ? [] : null;
  });
});

test("a deletion of a secret this device never held is kept, so an older blob cannot bring it back", async () => {
  await mergeRemotePayload("deleting-device", tombstone);
  expect(h.clocks).toEqual({ [KEY]: DELETED });

  await mergeRemotePayload("stale-device", holdingOldValue);
  expect(h.secrets).toEqual({});
});

test("a newer clock on an unchanged value counts as a change, the same clocks do not", () => {
  const rewritten = blob({ [KEY]: "old" }, { [KEY]: DELETED });
  expect(mergeBlobPayload(holdingOldValue, rewritten).changed).toBe(true);
  expect(mergeBlobPayload(rewritten, holdingOldValue).changed).toBe(false);
  expect(mergeBlobPayload(tombstone, tombstone).changed).toBe(false);
});

test("only a replacing import may drop secrets written since the merge read them", async () => {
  await mergeRemotePayload("device", holdingOldValue);
  await replaceWithPayloads([["device", tombstone]]);
  expect(imports().map((args) => args.replaceSecrets)).toEqual([false, true]);
});
