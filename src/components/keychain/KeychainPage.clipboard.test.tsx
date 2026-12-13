import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import type { Folder, Identity, SshKey } from "@/types";

function folder(id: string, over: Partial<Folder> = {}): Folder {
  return { id, name: id, created_at: "", object_type: "keychain", vault_id: "personal", updated_at: "", clocks: {}, ...over } as Folder;
}
function key(id: string, over: Partial<SshKey> = {}): SshKey {
  return { id, name: id, key_type: "ed25519", tags: [], vault_id: "personal", created_at: "", updated_at: "", clocks: {}, ...over } as SshKey;
}
function identity(id: string, over: Partial<Identity> = {}): Identity {
  return { id, name: id, username: "root", tags: [], vault_id: "personal", created_at: "", updated_at: "", clocks: {}, ...over } as Identity;
}

const h = vi.hoisted(() => ({
  keys: [] as unknown[],
  identities: [] as unknown[],
  folders: [] as unknown[],
  selected: [] as string[],
  activeFolderId: null as string | null,
  accessibleVaultIds: [] as string[],
  scopedVaultId: null as string | null,
  loadKeys: vi.fn(async () => {}),
  loadIdentities: vi.fn(async () => {}),
  saveKey: vi.fn(),
  updateKey: vi.fn(async () => {}),
  deleteKey: vi.fn(async () => {}),
  saveIdentity: vi.fn(),
  updateIdentity: vi.fn(async () => {}),
  deleteIdentity: vi.fn(async () => {}),
  saveFolder: vi.fn(),
  updateFolder: vi.fn(async () => {}),
  deleteFolder: vi.fn(async () => {}),
  moveObjectsToFolder: vi.fn(async () => {}),
  moveFolder: vi.fn(async () => {}),
  setSelection: vi.fn(),
  can: vi.fn((_permission: string, _vaultId: string) => true),
  confirmCrossVault: vi.fn(async () => true),
  getSecret: vi.fn(async (_k: string) => null as string | null),
  storeSecret: vi.fn(async (_k: string, _v: string) => {}),
  moveWithSecrets: vi.fn(async (_kind: string, _o: unknown, _to: string, update: () => Promise<unknown>) => {
    await update();
  }),
}));

vi.mock("@/services/vaultObjectStores", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/vaultObjectStores")>()),
  storeObjectPorts: (await import("@/test/objectPortsFrom")).objectPortsFrom(h),
  hydrateVaultObjectStores: async () => {},
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useCrossVaultPasteConfirm", () => ({
  useCrossVaultPasteConfirm: () => ({
    pending: null,
    confirmCrossVault: h.confirmCrossVault,
    accept: vi.fn(),
    cancel: vi.fn(),
  }),
}));

// ── Child components: rendered as inert, the adapter is what is under test ──
vi.mock("@/components/shared/SidePanelLayout", () => ({
  SidePanelLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/shared/DragSelectSurface", () => ({
  DragSelectSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/folders/FolderCard", () => ({ FolderCard: () => null }));
vi.mock("@/components/folders/FolderEditPanel", () => ({ FolderEditPanel: () => null }));
vi.mock("./KeychainToolbar", () => ({ KeychainToolbar: () => null }));
vi.mock("./KeyCards", () => ({ KeySection: () => null, IdentitySection: () => null }));
vi.mock("./KeyForm", () => ({ KeyForm: () => null }));
vi.mock("./IdentityForm", () => ({ IdentityForm: () => null }));
vi.mock("./KeyExportPanel", () => ({
  KeyExportPanel: () => null,
  sortByMode: <T,>(items: T[]) => items,
}));
vi.mock("@/components/shared/ConfirmModal", () => ({ ConfirmModal: () => null }));
vi.mock("@/components/shared/VaultCascadeModal", () => ({ VaultCascadeModal: () => null }));
vi.mock("@/components/shared/ClipboardPill", () => ({ ClipboardPill: () => null }));
vi.mock("@/components/shared/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("@/components/shared/ContextMenu", () => ({
  ContextMenu: () => null,
  useContextMenu: () => ({ pos: null, open: vi.fn(), close: vi.fn() }),
}));

// ── Selection / navigation: driven from `h` so tests can place the cursor ──
vi.mock("@/hooks/useDragSelection", () => ({
  useDragSelection: () => ({
    selectedIdSet: new Set(h.selected),
    selectionAreaRef: { current: null },
    itemAreaRef: { current: null },
    dragBox: null,
    handleItemSelect: vi.fn(),
    handleSelectionAreaMouseDown: vi.fn(),
    selectSingle: vi.fn(),
    setSelection: h.setSelection,
  }),
}));
vi.mock("@/hooks/useFolderNavigation", () => ({
  useFolderNavigation: () => ({
    folderPath: [],
    activeFolderId: h.activeFolderId,
    ejectTargetFolderId: null,
    visibleFolders: [],
    navigateInto: vi.fn(),
    navigateTo: vi.fn(),
    navigateToRoot: vi.fn(),
    onFolderDeleted: vi.fn(),
  }),
}));
vi.mock("@/hooks/useListKeyNav", () => ({
  useListKeyNav: () => ({ focusedId: null, setFocusedId: vi.fn() }),
}));
vi.mock("@/hooks/usePageBulkActions", () => ({ usePageBulkActions: () => {} }));
vi.mock("@/hooks/useDragToFolder", () => ({
  useDragToFolder: () => ({
    isDragging: false,
    dragOverFolderId: null,
    dragOverEject: false,
    handleDragStart: vi.fn(),
    handleFolderDragStart: vi.fn(),
    folderDropProps: () => ({}),
    ejectDropProps: () => ({}),
    reorderListProps: () => ({}),
  }),
}));
vi.mock("@/hooks/useSyncedFormKey", () => ({ useSyncedFormKey: () => 0 }));
vi.mock("@/hooks/useUIContributions", () => ({ useUIContributions: () => [] }));
vi.mock("@/hooks/useEffectivePinned", () => ({
  useEffectivePinnedPredicate: () => () => false,
  useEffectivePinned: () => false,
  useEffectivePinSource: () => null,
  nextPersonalPinValue: () => true,
}));
vi.mock("@/hooks/useAccessibleVaultIds", () => ({
  useAccessibleVaultIds: () => h.accessibleVaultIds,
  useScopedVaultId: () => h.scopedVaultId,
}));
vi.mock("@/hooks/useWritableVaultIds", () => ({ useDefaultVaultId: () => "personal" }));
vi.mock("@/hooks/usePermission", () => ({ usePermissions: () => h.can }));
vi.mock("@/hooks/useAllKeys", () => ({ useAllKeys: () => h.keys }));
vi.mock("@/hooks/useAllIdentities", () => ({ useAllIdentities: () => h.identities }));
vi.mock("@/hooks/useAllFolders", () => ({ useAllFolders: () => h.folders }));

// ── Stores: the boundary every adapter mutation must cross ──
function selectorStore<T extends object>(state: T) {
  return Object.assign(<R,>(sel?: (s: T) => R) => (sel ? sel(state) : state), {
    getState: () => state,
    setState: () => {},
  });
}

vi.mock("@/stores/keyStore", () => ({
  useKeyStore: selectorStore({
    loadKeys: h.loadKeys,
    saveKey: h.saveKey,
    updateKey: h.updateKey,
    deleteKey: h.deleteKey,
    get keys() { return h.keys; },
  }),
}));
vi.mock("@/stores/identityStore", () => ({
  useIdentityStore: selectorStore({
    loadIdentities: h.loadIdentities,
    saveIdentity: h.saveIdentity,
    updateIdentity: h.updateIdentity,
    deleteIdentity: h.deleteIdentity,
    get identities() { return h.identities; },
  }),
}));
vi.mock("@/stores/folderStore", () => ({
  useFolderStore: selectorStore({
    loadFolders: vi.fn(async () => {}),
    saveFolder: h.saveFolder,
    updateFolder: h.updateFolder,
    deleteFolder: h.deleteFolder,
    moveObjectsToFolder: h.moveObjectsToFolder,
    moveFolder: h.moveFolder,
  }),
}));
vi.mock("@/stores/uiStore", () => ({
  useUIStore: selectorStore({
    activeNav: "keychain",
    setOmniOpen: vi.fn(),
    keychainLayoutMode: "grid",
    setKeychainLayoutMode: vi.fn(),
    keychainSortMode: "name",
    setKeychainSortMode: vi.fn(),
    keychainPendingAction: null,
    setKeychainPendingAction: vi.fn(),
    openImportExport: vi.fn(),
  }),
}));
vi.mock("@/stores/vaultStore", () => ({
  useVaultStore: selectorStore({ selectedVaultIds: ["personal"], vaults: [] }),
}));
vi.mock("@/stores/teamStore", () => ({ useTeamStore: selectorStore({ teams: [] }) }));
vi.mock("@/stores/syncPrefsStore", () => ({
  useSyncPrefsStore: selectorStore({
    excludedIds: [], syncTypes: [], isObjectSynced: () => true, toggleExcluded: vi.fn(),
  }),
}));
vi.mock("@/services/vault", () => ({
  storeSecret: h.storeSecret, getSecret: h.getSecret, deleteSecret: vi.fn(async () => {}),
}));
vi.mock("@/services/vaultObjectSecrets", () => ({ moveWithSecrets: h.moveWithSecrets }));
vi.mock("@/services/teamVaultPermissions", () => ({ buildTeamVaultTransferPlan: () => ({ allowed: true }) }));

import KeychainPage from "./KeychainPage";
import { useVaultClipboardStore } from "@/stores/vaultClipboardStore";
import { useHistoryStore } from "@/stores/historyStore";

const dispatch = async (name: string) => {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(name));
    await Promise.resolve();
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  h.saveKey.mockImplementation(async (d: Partial<SshKey>) => key("new-key", d));
  h.saveIdentity.mockImplementation(async (d: Partial<Identity>) => identity("new-identity", d));
  h.saveFolder.mockImplementation(async (d: Partial<Folder>) => folder("new-folder", d));
  h.keys = [];
  h.identities = [];
  h.folders = [];
  h.selected = [];
  h.activeFolderId = null;
  h.accessibleVaultIds = [];
  h.scopedVaultId = null;
  h.can.mockReturnValue(true);
  h.confirmCrossVault.mockImplementation(async () => true);
  h.getSecret.mockResolvedValue(null);
  h.deleteKey.mockImplementation(async () => {});
  h.deleteIdentity.mockImplementation(async () => {});
  useVaultClipboardStore.getState().clear();
  useHistoryStore.setState({ past: [], future: [], bypassing: false, suppressing: false, canUndo: false, canRedo: false });
});
afterEach(cleanup);

test("classify sorts a mixed selection into folders, keys, identities and neither", async () => {
  h.folders = [folder("f1")];
  h.keys = [key("k1")];
  h.identities = [identity("i1")];
  h.selected = ["f1", "k1", "i1", "ghost"];
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");

  const clipboard = useVaultClipboardStore.getState().clipboard!;
  expect(clipboard.folderIds).toEqual(["f1"]);
  expect(clipboard.items).toEqual([{ id: "k1", kind: "key" }, { id: "i1", kind: "identity" }]);
});

test("a mixed cut issues one moveObjectsToFolder call per object type", async () => {
  h.folders = [folder("f1"), folder("f2")];
  h.keys = [key("k1", { folder_id: "f1" })];
  h.identities = [identity("i1", { folder_id: "f1" })];
  h.selected = ["k1", "i1"];
  h.activeFolderId = "f2";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveObjectsToFolder).toHaveBeenCalledWith(["k1"], "key", "f2");
  expect(h.moveObjectsToFolder).toHaveBeenCalledWith(["i1"], "identity", "f2");
});

test("a folder is never reparented under its own descendant", async () => {
  h.folders = [folder("f1"), folder("f2", { parent_folder_id: "f1" })];
  h.selected = ["f1"];
  h.activeFolderId = "f2";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveFolder).not.toHaveBeenCalled();
  expect(h.updateFolder).not.toHaveBeenCalled();
});

test("a folder is never reparented under itself", async () => {
  h.folders = [folder("f1")];
  h.keys = [key("k1", { folder_id: "f1" })];
  h.selected = ["f1"];
  // Standing inside f1 makes f1 both the cut folder and the paste target.
  h.activeFolderId = "f1";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveFolder).not.toHaveBeenCalled();
});

test("a paste at the root leaves each object in the vault it already had", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.keys = [key("k1", { vault_id: "team-1", folder_id: "tf" })];
  h.identities = [identity("i1", { vault_id: "team-1", folder_id: "tf" })];
  h.selected = ["k1", "i1"];
  h.activeFolderId = null;
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveObjectsToFolder).toHaveBeenCalledWith(["k1"], "key", null);
  expect(h.moveObjectsToFolder).toHaveBeenCalledWith(["i1"], "identity", null);
  expect(h.updateKey).not.toHaveBeenCalled();
  expect(h.updateIdentity).not.toHaveBeenCalled();
});

test("a folder paste at the root does not migrate the subtree out of its vault", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" }), folder("sub", { vault_id: "team-1", parent_folder_id: "tf" })];
  h.keys = [key("k1", { vault_id: "team-1", folder_id: "sub" })];
  h.selected = ["sub"];
  h.activeFolderId = null;
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveFolder).toHaveBeenCalledWith("sub", null);
  expect(h.updateFolder).not.toHaveBeenCalled();
  expect(h.updateKey).not.toHaveBeenCalled();
});

test("a cut into a team-vault folder migrates the key instead of only reparenting it", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.keys = [key("k1", { vault_id: "personal" })];
  h.selected = ["k1"];
  h.activeFolderId = "tf";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveObjectsToFolder).not.toHaveBeenCalled();
  expect(h.updateKey).toHaveBeenCalledWith("k1", expect.objectContaining({ vault_id: "team-1", folder_id: "tf" }));
});

test("a cut into a team vault transfers the key's private material to that vault", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.keys = [key("k1", { vault_id: "personal" })];
  h.selected = ["k1"];
  h.activeFolderId = "tf";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveWithSecrets).toHaveBeenCalledWith("key", expect.objectContaining({ id: "k1" }), "team-1", expect.any(Function));
  expect(h.updateKey).toHaveBeenCalledWith("k1", expect.objectContaining({ vault_id: "team-1" }));
});

test("a cut into a team vault transfers an identity's password to that vault", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.identities = [identity("i1", { vault_id: "personal" })];
  h.selected = ["i1"];
  h.activeFolderId = "tf";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.updateIdentity).toHaveBeenCalledWith("i1", expect.objectContaining({ vault_id: "team-1", folder_id: "tf" }));
  expect(h.moveWithSecrets).toHaveBeenCalledWith("identity", expect.objectContaining({ id: "i1" }), "team-1", expect.any(Function));
});

test("a copy into a team-vault folder creates the duplicate there with its secret", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.keys = [key("k1", { vault_id: "personal" })];
  h.selected = ["k1"];
  h.activeFolderId = "tf";
  h.getSecret.mockImplementation(async (k: string) => (k === "key:k1:private" ? "PRIV" : null));
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-copy");
  await dispatch("voltius:clipboard-paste");

  expect(h.saveKey).toHaveBeenCalledWith(expect.objectContaining({ vault_id: "team-1", folder_id: "tf" }));
  expect(h.storeSecret).toHaveBeenCalledWith("key:new-key:private", "PRIV");
});

test("cloning a folder suffixes the root only, not the keys inside it", async () => {
  h.folders = [folder("f1", { name: "Prod" })];
  h.keys = [key("k1", { name: "id_ed25519", folder_id: "f1" })];
  h.selected = ["f1"];
  h.activeFolderId = null;
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-copy");
  await dispatch("voltius:clipboard-paste");

  expect(h.saveFolder).toHaveBeenCalledWith(expect.objectContaining({ name: "Prod (copy)" }));
  expect(h.saveKey).toHaveBeenCalledWith(expect.objectContaining({ name: "id_ed25519" }));
});

test("a cloned identity points at the clone of the key cloned with it", async () => {
  h.folders = [folder("f1")];
  h.keys = [key("k1", { folder_id: "f1" })];
  h.identities = [identity("i1", { folder_id: "f1", key_id: "k1" })];
  h.selected = ["f1"];
  h.activeFolderId = null;
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-copy");
  await dispatch("voltius:clipboard-paste");

  expect(h.saveIdentity).toHaveBeenCalledWith(expect.objectContaining({ key_id: "new-key" }));
});

// Without the remap the clone keeps pointing at the personal-vault original, so
// every teammate sees an identity whose key they cannot resolve.
test("copying a key and the identity referencing it relinks the clone to the cloned key", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.keys = [key("k1")];
  h.identities = [identity("i1", { key_id: "k1" })];
  h.selected = ["k1", "i1"];
  h.activeFolderId = "tf";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-copy");
  await dispatch("voltius:clipboard-paste");

  expect(h.saveIdentity).toHaveBeenCalledWith(
    expect.objectContaining({ key_id: "new-key", vault_id: "team-1" }),
  );
});

// handleDeleteKey swallows the error into the banner; going through it here would
// let historyStore.undo treat a refused delete as a successful undo.
test("a rejected delete propagates out of deleteItems so undo reports the failure", async () => {
  h.keys = [key("k1")];
  h.selected = ["k1"];
  h.activeFolderId = null;
  const { rerender } = render(<KeychainPage />);

  await dispatch("voltius:clipboard-copy");
  await dispatch("voltius:clipboard-paste");
  expect(h.saveKey).toHaveBeenCalled();

  // The clone is now in the store, so undo can find it to delete.
  h.keys = [key("k1"), key("new-key")];
  rerender(<KeychainPage />);
  h.deleteKey.mockRejectedValue(new Error("403 forbidden"));

  await act(async () => { await useHistoryStore.getState().undo(); });

  expect(h.deleteKey).toHaveBeenCalledWith("new-key");
  expect(useHistoryStore.getState().past).toHaveLength(1);
  expect(useHistoryStore.getState().canUndo).toBe(true);
  expect(useHistoryStore.getState().canRedo).toBe(false);
});

test("a folder cut is blocked when a nested identity references a key outside the destination vault", async () => {
  h.folders = [folder("f1"), folder("tf", { vault_id: "team-1" })];
  h.identities = [identity("i1", { folder_id: "f1", key_id: "k1" })];
  h.keys = [key("k1", { vault_id: "personal" })];
  h.selected = ["f1"];
  h.activeFolderId = "tf";
  // Full rights over folders and identities in the destination; only the key the
  // subtree depends on is out of reach there.
  h.can.mockImplementation((p: string, v: string) => !(p === "EDIT_KEYS" && v === "team-1"));
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.moveFolder).not.toHaveBeenCalled();
  expect(h.updateFolder).not.toHaveBeenCalled();
  expect(h.updateIdentity).not.toHaveBeenCalled();
});

test("a folder cut whose referenced key already lives in the destination vault is not blocked", async () => {
  h.folders = [folder("f1"), folder("tf", { vault_id: "team-1" })];
  h.identities = [identity("i1", { folder_id: "f1", key_id: "k1" })];
  h.keys = [key("k1", { vault_id: "team-1" })];
  h.selected = ["f1"];
  h.activeFolderId = "tf";
  h.can.mockImplementation((p: string, v: string) => !(p === "EDIT_KEYS" && v === "team-1"));
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.updateFolder).toHaveBeenCalled();
});

test("a rejected folder paste keeps the clipboard so the user can retry", async () => {
  h.folders = [folder("f1"), folder("f2", { parent_folder_id: "f1" })];
  h.selected = ["f1"];
  h.activeFolderId = "f2";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(useVaultClipboardStore.getState().clipboard?.folderIds).toEqual(["f1"]);
});

test("declining the cross-vault confirmation aborts the paste", async () => {
  h.confirmCrossVault.mockImplementation(async () => false);
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.keys = [key("k1", { vault_id: "personal" })];
  h.selected = ["k1"];
  h.activeFolderId = "tf";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.confirmCrossVault).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }));
  expect(h.updateKey).not.toHaveBeenCalled();
  expect(h.moveObjectsToFolder).not.toHaveBeenCalled();
});

test("a same-vault paste is not gated on a confirmation", async () => {
  h.folders = [folder("f1", { vault_id: "personal" })];
  h.keys = [key("k1", { vault_id: "personal" })];
  h.selected = ["k1"];
  h.activeFolderId = "f1";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.confirmCrossVault).not.toHaveBeenCalled();
  expect(h.moveObjectsToFolder).toHaveBeenCalled();
});

// moveObjectsToFolder writes to the DB without updating the key/identity stores, so
// without the reload the pasted objects stay invisible until the page is remounted.
test("a mixed cut-paste reloads both touched stores after the move, in both directions", async () => {
  h.folders = [folder("f1"), folder("f2")];
  h.keys = [key("k1", { folder_id: "f1" })];
  h.identities = [identity("i1", { folder_id: "f1" })];
  h.selected = ["k1", "i1"];
  h.activeFolderId = "f2";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.loadKeys.mock.invocationCallOrder.slice(-1)[0]).toBeGreaterThan(
    h.moveObjectsToFolder.mock.invocationCallOrder[0]!,
  );
  expect(h.loadIdentities.mock.invocationCallOrder.slice(-1)[0]).toBeGreaterThan(
    h.moveObjectsToFolder.mock.invocationCallOrder[1]!,
  );

  h.moveObjectsToFolder.mockClear();
  h.loadKeys.mockClear();
  h.loadIdentities.mockClear();
  await act(async () => { await useHistoryStore.getState().undo(); });

  expect(h.moveObjectsToFolder).toHaveBeenCalledWith(["k1"], "key", "f1");
  expect(h.moveObjectsToFolder).toHaveBeenCalledWith(["i1"], "identity", "f1");
  expect(h.loadKeys.mock.invocationCallOrder.slice(-1)[0]).toBeGreaterThan(
    h.moveObjectsToFolder.mock.invocationCallOrder[0]!,
  );
  expect(h.loadIdentities.mock.invocationCallOrder.slice(-1)[0]).toBeGreaterThan(
    h.moveObjectsToFolder.mock.invocationCallOrder[1]!,
  );
});

// As on Hosts: the old refusal depended on the user lacking EDIT_KEYS, so anyone
// who had it pasted through and left the identity pointing at a key elsewhere.
test("an identity cut carries the key it points at into the destination", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.identities = [{ id: "i1", name: "root", username: "root", key_id: "k1", tags: [], vault_id: "personal" }];
  h.keys = [{ id: "k1", name: "id_ed25519", key_type: "ed25519", tags: [], vault_id: "personal" }];
  h.selected = ["i1"];
  h.activeFolderId = "tf";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.confirmCrossVault).toHaveBeenCalledWith(expect.objectContaining({
    cascade: [expect.objectContaining({ type: "key", id: "k1", action: "move" })],
  }));
  expect(h.updateKey).toHaveBeenCalledWith("k1", expect.objectContaining({ vault_id: "team-1" }));
  expect(h.updateIdentity).toHaveBeenCalledWith("i1", expect.objectContaining({ vault_id: "team-1", key_id: "k1" }));
});

// Cutting the key alongside its identity resolves the reference in the
// destination, so it must not be treated as dangling.
test("an identity cut is allowed when its key travels in the same paste", async () => {
  h.folders = [folder("tf", { vault_id: "team-1" })];
  h.identities = [{ id: "i1", name: "root", username: "root", key_id: "k1", tags: [], vault_id: "personal" }];
  h.keys = [{ id: "k1", name: "id_ed25519", key_type: "ed25519", tags: [], vault_id: "personal" }];
  h.selected = ["i1", "k1"];
  h.activeFolderId = "tf";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.updateIdentity).toHaveBeenCalledWith("i1", expect.objectContaining({ vault_id: "team-1" }));
  expect(h.updateKey).toHaveBeenCalledWith("k1", expect.objectContaining({ vault_id: "team-1" }));
});

// The root of a view scoped to one vault IS that vault's root, so a paste there
// migrates into it instead of leaving the object in the vault it came from.
test("a root cut migrates into the one vault the view is scoped to", async () => {
  h.keys = [key("k1", { vault_id: "personal" })];
  h.selected = ["k1"];
  h.activeFolderId = null;
  h.accessibleVaultIds = ["team-1"];
  h.scopedVaultId = "team-1";
  render(<KeychainPage />);

  await dispatch("voltius:clipboard-cut");
  await dispatch("voltius:clipboard-paste");

  expect(h.updateKey).toHaveBeenCalledWith("k1", expect.objectContaining({ vault_id: "team-1" }));
});

// The clipboard outlives a change of the vault filter: a folder copied in one
// vault is off screen once the view switches to another, but it still exists.
test("a folder copied before switching vaults pastes with its nested folders and contents", async () => {
  h.folders = [folder("f1", { name: "Prod" }), folder("f2", { name: "Inner", parent_folder_id: "f1" })];
  h.keys = [key("k1", { name: "nested", folder_id: "f2" })];
  h.selected = ["f1"];
  h.accessibleVaultIds = ["personal"];
  h.scopedVaultId = "personal";
  const { rerender } = render(<KeychainPage />);
  await dispatch("voltius:clipboard-copy");

  h.selected = [];
  h.accessibleVaultIds = ["team-1"];
  h.scopedVaultId = "team-1";
  rerender(<KeychainPage />);
  await dispatch("voltius:clipboard-paste");

  expect(h.saveFolder).toHaveBeenCalledWith(expect.objectContaining({ name: "Prod", vault_id: "team-1" }));
  expect(h.saveFolder).toHaveBeenCalledWith(expect.objectContaining({ name: "Inner", vault_id: "team-1" }));
  expect(h.saveKey).toHaveBeenCalledWith(expect.objectContaining({ name: "nested", vault_id: "team-1" }));
});
