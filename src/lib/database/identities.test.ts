import { beforeEach, expect, test, vi } from "vitest";
import { identityPassword } from "./identities";
const h = vi.hoisted(() => ({ can: vi.fn(), read: vi.fn() }));
vi.mock("@/hooks/usePermission", () => ({ usePermissions: () => h.can }));
vi.mock("@/services/permissionsFromStores", () => ({
  canFromStoresAsync: async () => h.can,
}));
vi.mock("@/services/secretRouting", () => ({ readSecretAt: h.read }));
vi.mock("@/stores/teamStore", () => ({
  useTeamStore: { getState: () => ({ teams: [{ id: "team" }] }) },
}));
vi.mock("@/stores/vaultStore", () => ({
  useVaultStore: {
    getState: () => ({ vaults: [{ id: "shared", teamId: "team" }] }),
  },
}));
vi.mock("@/stores/identityStore", () => ({
  useIdentityStore: {
    getState: () => ({
      identities: [{ id: "own", username: "local", vault_id: "personal" }],
      teamIdentities: {
        team: [{ id: "shared-id", username: "shared-user", vault_id: "team" }],
      },
    }),
  },
}));
beforeEach(() => {
  vi.resetAllMocks();
  h.can.mockReturnValue(true);
  h.read.mockResolvedValue("current-test-value");
});
test("only permitted identities in the saved vault can supply a password", async () => {
  await expect(identityPassword('["personal"]', "shared-id")).rejects.toThrow(
    "unavailable",
  );
  h.can.mockImplementation((p) => p !== "VIEW_SECRETS");
  await expect(identityPassword('["shared"]', "shared-id")).rejects.toThrow(
    "permission",
  );
  expect(h.read).not.toHaveBeenCalled();
});
test("use the current password from the identity owner and fail on a missing password", async () => {
  expect(await identityPassword('["shared"]', "shared-id")).toBe(
    "current-test-value",
  );
  expect(h.read).toHaveBeenCalledWith("team", "identity:shared-id:password");
  h.read.mockResolvedValueOnce(null);
  await expect(identityPassword('["personal"]', "own")).rejects.toThrow(
    "no available password",
  );
});
