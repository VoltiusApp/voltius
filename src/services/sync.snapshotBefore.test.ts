// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ invoke: vi.fn(), appFetch: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/http", () => ({ appFetch: h.appFetch }));
vi.mock("@/services/teamDataManager", () => ({ onTeamLogin: vi.fn(async () => {}) }));

type SyncModule = typeof import("./sync");
let sync: SyncModule;

function jwt(): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o));
  return `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

const putBodies = () =>
  h.appFetch.mock.calls
    .filter(([url, init]) => String(url).endsWith("/v1/sync/blob") && init?.method === "PUT")
    .map(([, init]) => JSON.parse(String(init.body)));

beforeEach(async () => {
  vi.resetModules();
  h.invoke.mockReset();
  h.appFetch.mockReset();
  sync = await import("./sync");
  const { setVaultKey } = await import("@/services/vault");
  setVaultKey([1, 2, 3]);
  localStorage.setItem("voltius.device_id", "local-device");
  h.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "keychain_get") {
      if (args?.key === "server_url") return "https://sync.example.com";
      if (args?.key === "jwt") return jwt();
      if (args?.key === "account_id") return "account-1";
      return null;
    }
    if (cmd === "backup_export") return [];
    return cmd.endsWith("_list") ? [] : null;
  });
  h.appFetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  const { useSubscriptionStore } = await import("@/stores/subscriptionStore");
  useSubscriptionStore.setState({ isPro: true });
});

test("push_owes_a_failed_snapshot_before_to_the_next_push", async () => {
  h.appFetch.mockImplementationOnce(async () => ({ ok: false, status: 503, json: async () => ({}) }));
  await expect(sync.push({ snapshotBefore: true })).rejects.toThrow();
  await sync.push();
  await sync.push();
  expect(putBodies().map((b) => b.snapshot_before === true)).toEqual([true, true, false]);
});

test("a_sync_asked_for_during_an_exclusive_run_pushes_after_it", async () => {
  await sync.runExclusiveSync(async () => {
    await sync.push();
    void sync.syncNow(true);
    await new Promise((r) => setTimeout(r, 20));
    await sync.push({ snapshotBefore: true });
  });
  await vi.waitFor(() => expect(putBodies()).toHaveLength(3), { timeout: 3000 });
  expect(putBodies().map((b) => b.snapshot_before === true)).toEqual([false, true, false]);
});

test("push_sends_snapshot_before_only_when_asked", async () => {
  await sync.push();
  await sync.push({ snapshotBefore: true });
  const [plain, snap] = putBodies();
  expect("snapshot_before" in plain).toBe(false);
  expect(snap.snapshot_before).toBe(true);
});

test("a_halted_push_does_not_owe_a_snapshot_before", async () => {
  sync.haltSync();
  await expect(sync.push({ snapshotBefore: true })).rejects.toThrow("halted");
  sync.resumeSync();
  await sync.push();
  expect(putBodies().map((b) => b.snapshot_before === true)).toEqual([false]);
});
