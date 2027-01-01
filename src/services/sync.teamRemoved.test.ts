// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const deleted: string[] = [];
  return {
    deleted,
    listed: [] as { id: string; name: string }[],
    members: new Set<string>(),
    purge: vi.fn(async (keys: string[]) => {
      deleted.push(...keys);
      return keys;
    }),
  };
});

vi.mock("@/services/vault", () => ({
  getSecret: vi.fn(),
  storeSecret: vi.fn(),
  purgeLocalSecrets: h.purge,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

// The removal path re-reads the team list to compute the membership delta; an
// empty list is what "you were removed from t1" looks like on the wire.
vi.mock("@/services/teamService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/teamService")>()),
  listTeams: vi.fn(async () => h.listed),
  isStillMember: vi.fn(async (teamId: string) => h.members.has(teamId)),
}));

vi.mock("@/services/teamDataManager", () => ({
  refreshAwaitingKeyTeams: vi.fn(async () => {}),
  joinAndLoadTeamVault: vi.fn(async () => {}),
  onTeamLogin: vi.fn(async () => {}),
}));

import { clearTeamStoresAndSecrets } from "./teamVaultSync";
import { handleRealtimeEvent, offboardingSettled } from "./sync";
import { teamSecretCache } from "@/services/teamSecretCache";
import { usePendingTeamSecretUploadStore } from "@/stores/pendingTeamSecretUploadStore";
import { useConnectionStore } from "@/stores/connectionStore";
import { useKeyStore } from "@/stores/keyStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useTeamStore } from "@/stores/teamStore";
import { useTeamVaultStateStore } from "@/stores/teamVaultStateStore";
import { makeTeam } from "@/test/team";

beforeEach(async () => {
  await offboardingSettled();
  h.listed = [];
  h.members.clear();
  h.deleted.length = 0;
  h.purge.mockClear();
  teamSecretCache.clearAll();
  usePendingTeamSecretUploadStore.getState().clearAll();
  useConnectionStore.setState({ teamConnections: {} });
  useKeyStore.setState({ teamKeys: {} });
  useIdentityStore.setState({ teamIdentities: {} });
  useTeamStore.setState({ teams: [] });
});

function seedTeamObjects(): void {
  useConnectionStore.setState({
    teamConnections: { t1: [{ id: "c1", name: "web", host: "h", port: 22 } as never] },
  });
  useKeyStore.setState({ teamKeys: { t1: [{ id: "k1", name: "deploy" } as never] } });
  useIdentityStore.setState({ teamIdentities: { t1: [{ id: "i1", name: "root" } as never] } });
}

test("deletes every team secret from the keychain and empties the stores", async () => {
  seedTeamObjects();

  await clearTeamStoresAndSecrets("t1");

  expect(h.deleted).toEqual(
    expect.arrayContaining([
      "password:c1",
      "passphrase:c1",
      "key:c1",
      "key:k1:private",
      "key:k1:public",
      "key:k1:passphrase",
      "identity:i1:password",
    ]),
  );
  expect(useConnectionStore.getState().teamConnections.t1 ?? []).toEqual([]);
  expect(useKeyStore.getState().teamKeys.t1 ?? []).toEqual([]);
  expect(useIdentityStore.getState().teamIdentities.t1 ?? []).toEqual([]);
});

test("deletes nothing when the stores were already emptied first", async () => {
  // The wipe builds its keys from the object IDs, so empty stores mean nothing
  // to delete. This pins that shape; the caller's ordering is covered below.
  await clearTeamStoresAndSecrets("t1");

  expect(h.deleted).toEqual([]);
});

test("wipes the keychain before onTeamRemoved empties the stores", async () => {
  // The wipe derives its keychain keys from the object IDs held in the stores,
  // so onTeamRemoved must call it while those stores are still populated. The
  // two tests above exercise clearTeamStoresAndSecrets in isolation and pass
  // against either ordering; this one drives the real removal path (#216).
  useTeamStore.setState({ teams: [{ id: "t1", name: "Ops", role_ids: [] } as never] });
  seedTeamObjects();

  await handleRealtimeEvent("membership_changed", "device-1");

  // The handler kicks the membership delta off without awaiting it, so the
  // removal lands a few ticks after the event returns.
  await vi.waitFor(() =>
    expect(h.deleted).toEqual(
      expect.arrayContaining(["password:c1", "key:k1:private", "identity:i1:password"]),
    ),
  );
  expect(useConnectionStore.getState().teamConnections.t1 ?? []).toEqual([]);
});

test.each([
  ["closes", "loaded", false],
  ["opens", "company_sign_in", true],
] as const)("a vault %s by what the list says, even when the list said so before", async (_, status, open) => {
  const standing = { provider: "team:t1", name: "Acme", required: true, max_age_days: 1, signed_in_at: null, open } as const;
  const team = { ...makeTeam("t1"), company_sign_in: standing };
  h.listed = [team];
  useTeamStore.setState({ teams: [team] });
  useTeamVaultStateStore.setState({ statusByTeamId: { t1: status } });

  await useTeamStore.getState().loadTeams();

  await vi.waitFor(() => expect(useTeamVaultStateStore.getState().statusByTeamId.t1 === "company_sign_in").toBe(!open));
});

test("removal from a team drops its cached secrets and purges local copies in one call", async () => {
  teamSecretCache.set("t1", "password:c1", "pw");
  teamSecretCache.set("t2", "password:c2", "keep");
  useTeamStore.setState({ teams: [{ id: "t1", name: "Ops", role_ids: [] } as never] });
  seedTeamObjects();

  await handleRealtimeEvent("membership_changed", "device-1");

  await vi.waitFor(() => expect(teamSecretCache.get("t1", "password:c1")).toBeUndefined());
  expect(teamSecretCache.get("t2", "password:c2")).toBe("keep");
  expect(h.purge.mock.calls).toEqual([[expect.arrayContaining(["password:c1"])]]);
});

test("removal from a team drops its pending uploads and purges their local copies", async () => {
  usePendingTeamSecretUploadStore.getState().enqueue("t1", ["password:c1"]);
  usePendingTeamSecretUploadStore.getState().enqueue("t2", ["password:c2"]);
  useTeamStore.setState({ teams: [{ id: "t1", name: "Ops", role_ids: [] } as never] });
  seedTeamObjects();

  await handleRealtimeEvent("membership_changed", "device-1");

  await vi.waitFor(() => expect(h.deleted).toContain("password:c1"));
  expect(usePendingTeamSecretUploadStore.getState().keysByTeamId).toEqual({ t2: ["password:c2"] });
});

test("any team list refresh offboards a team it no longer shows (#790)", async () => {
  useTeamStore.setState({ teams: [{ id: "t1", name: "Ops", role_ids: [] } as never] });
  seedTeamObjects();

  await useTeamStore.getState().loadTeams();

  await vi.waitFor(() => expect(h.deleted).toContain("password:c1"));
  expect(useConnectionStore.getState().teamConnections.t1 ?? []).toEqual([]);
});

test("data held for a team that is no longer listed is offboarded too", async () => {
  seedTeamObjects();

  await useTeamStore.getState().loadTeams();

  await vi.waitFor(() => expect(h.deleted).toContain("password:c1"));
});

test("a list that omits a team the server still confirms keeps its secrets", async () => {
  h.members.add("t1");
  useTeamStore.setState({ teams: [{ id: "t1", name: "Ops", role_ids: [] } as never] });
  seedTeamObjects();

  await useTeamStore.getState().loadTeams();
  await new Promise((r) => setTimeout(r, 50));

  expect(h.deleted).toEqual([]);
  expect(useConnectionStore.getState().teamConnections.t1).toHaveLength(1);
});

test("removal from a team revokes every host in it", async () => {
  const { onConnectionsRevoked } = await import("@/services/connectionRevocations");
  const revoked: string[][] = [];
  const stop = onConnectionsRevoked((ids) => revoked.push([...ids]));
  useTeamStore.setState({ teams: [{ id: "t1", name: "Ops", role_ids: [] } as never] });
  seedTeamObjects();

  await handleRealtimeEvent("membership_changed", "device-1");

  await vi.waitFor(() => expect(revoked).toEqual([["c1"]]));
  stop();
});
