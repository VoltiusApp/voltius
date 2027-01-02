// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => {
  const save = (id: string) => vi.fn(async (data: Record<string, unknown>) => ({ id, ...data }));
  return { connection: save("c1"), identity: save("i1"), key: save("k1") };
});
vi.mock("@/services/connections", () => ({ saveConnection: h.connection, listConnections: vi.fn(async () => []) }));
vi.mock("@/services/identities", () => ({ saveIdentity: h.identity, listIdentities: vi.fn(async () => []) }));
vi.mock("@/services/keys", () => ({ saveKey: h.key, listKeys: vi.fn(async () => []) }));
vi.mock("@/services/vault", async (original) => ({
  ...await original<typeof import("@/services/vault")>(),
  storeSecret: vi.fn(async () => {}),
}));

import { createHostPluginAPI } from "./runtime";
import { useFolderStore } from "@/stores/folderStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { useVaultStore } from "@/stores/vaultStore";
import type { Folder } from "@/types";

const folder = (id: string, object_type: string) => ({ id, name: id, object_type, vault_id: "v1" }) as Folder;
const host = { host: "h", port: 22, username: "u", auth_type: "password" as const };
const api = createHostPluginAPI("test:placement", ["connections:write", "identities:write", "keys:write"]);

beforeEach(() => {
  vi.clearAllMocks();
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }, { id: "v1", name: "Lab" }] });
  // Filled by the load, as in an app where no page opened yet.
  useFolderStore.setState({ folders: [] });
  vi.spyOn(useFolderStore.getState(), "loadFolders").mockImplementation(async () => {
    useFolderStore.setState({ folders: [folder("hosts", "connection"), folder("logins", "keychain")] });
  });
  vi.spyOn(useSnippetFolderStore.getState(), "loadFolders").mockResolvedValue();
});

test("a new host, identity and key go to the folder asked for, and to its vault", async () => {
  await api.connections.create({ ...host, folder_id: "hosts" });
  await api.identities.create({ username: "u", folder_id: "logins" });
  await api.keys.create({ name: "k", folder_id: "logins" }, "PRIVATE");
  expect(h.connection).toHaveBeenCalledWith(expect.objectContaining({ folder_id: "hosts", vault_id: "v1" }));
  expect(h.identity).toHaveBeenCalledWith(expect.objectContaining({ username: "u", tags: [], folder_id: "logins", vault_id: "v1" }));
  expect(h.key).toHaveBeenCalledWith(expect.objectContaining({ name: "k", folder_id: "logins", vault_id: "v1" }));
});

test("nothing is saved when a folder can't hold it", async () => {
  await expect(api.identities.create({ username: "u", folder_id: "hosts" })).rejects.toThrow(/not keychain/);
  await expect(api.keys.create({ folder_id: "hosts" }, "PRIVATE")).rejects.toThrow(/not keychain/);
  await expect(api.connections.bulkImport([host, { ...host, folder_id: "logins" }])).rejects.toThrow(/not connection/);
  expect(h.identity).not.toHaveBeenCalled();
  expect(h.key).not.toHaveBeenCalled();
  expect(h.connection).not.toHaveBeenCalled();
});
