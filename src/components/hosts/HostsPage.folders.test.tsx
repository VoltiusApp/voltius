import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import type { Connection, Folder, Identity, SshKey } from "@/types";
import type { CascadeEntry } from "@/services/vaultClipboard";
import { runPaste } from "@/services/vaultClipboard";

function folder(id: string, over: Partial<Folder> = {}): Folder {
  return { id, name: id, created_at: "", object_type: "connection", vault_id: "personal", updated_at: "", clocks: {}, ...over };
}
function key(id: string, over: Partial<SshKey> = {}): SshKey {
  return { id, name: id, key_type: "ed25519", tags: [], vault_id: "personal", created_at: "", updated_at: "", clocks: {}, ...over } as SshKey;
}
function identity(id: string, over: Partial<Identity> = {}): Identity {
  return { id, name: id, username: "root", tags: [], vault_id: "personal", created_at: "", updated_at: "", clocks: {}, ...over } as Identity;
}
function conn(id: string, over: Partial<Connection> = {}): Connection {
  return { id, host: `${id}.example`, port: 22, username: "root", auth_type: "password", tags: [], vault_id: "personal", created_at: "", updated_at: "", clocks: {}, ...over } as Connection;
}

const h = vi.hoisted(() => ({
  connections: [] as unknown[],
  folders: [] as unknown[],
  identities: [] as unknown[],
  keys: [] as unknown[],
  vaults: [] as unknown[],
  teams: [] as unknown[],
  visibleFolders: [] as unknown[],
  folderCardProps: [] as Record<string, unknown>[],
  folderEditPanels: 0,
  hostCardProps: [] as Record<string, unknown>[],
  formProps: [] as { kind: string; placement?: unknown }[],
  toolbarProps: {} as Record<string, unknown>,
  navFolders: [] as unknown[],
  folderPath: [] as unknown[],
  ejectTargetFolderId: null as string | null,
  activeFolderId: null as string | null,
  accessibleVaultIds: [] as string[],
  allFolders: false,
  sortMode: "name",
  reorder: undefined as { blockedReason: (listId: string, ids: string[]) => string | null } | undefined,
  onDropToFolder: undefined as ((ids: string[], folderId: string) => Promise<void>) | undefined,
  cascades: [] as { targetVaultName: string; mode: string; cascade: CascadeEntry[] }[],
  navigateTo: vi.fn(),
  navigateToRoot: vi.fn(),
  updateFolder: vi.fn(async (_id: string, _data?: unknown) => {}),
  saveFolder: vi.fn(),
  updateConnection: vi.fn(async (_id: string, _data?: unknown) => {}),
  saveConnection: vi.fn(async (_data?: unknown) => ({ id: "new-conn" })),
  updateKey: vi.fn(async (_id: string, _data?: unknown) => {}),
  updateIdentity: vi.fn(async (_id: string, _data?: unknown) => {}),
  can: vi.fn((_permission: string, _vaultId: string) => true),
  confirmModals: [] as Record<string, unknown>[],
  bulkOnDelete: null as ((ids: string[]) => void) | null,
}));

vi.mock("@/services/vaultObjectStores", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/vaultObjectStores")>()),
  storeObjectPorts: (await import("@/test/objectPortsFrom")).objectPortsFrom(h),
  hydrateVaultObjectStores: async () => {},
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useCrossVaultPasteConfirm", () => ({
  useCrossVaultPasteConfirm: () => ({
    pending: null,
    confirmCrossVault: async (summary: { targetVaultName: string; mode: string; cascade: CascadeEntry[] }) => {
      h.cascades.push(summary);
      return true;
    },
    accept: vi.fn(),
    cancel: vi.fn(),
  }),
}));

vi.mock("@/components/shared/SidePanelLayout", () => ({
  SidePanelLayout: ({ children, panel }: { children: React.ReactNode; panel?: React.ReactNode }) => <div>{children}{panel}</div>,
}));
vi.mock("@/components/shared/DragSelectSurface", () => ({
  DragSelectSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/folders/FolderCard", () => ({
  FolderCard: (props: Record<string, unknown>) => { h.folderCardProps.push(props); return null; },
}));
vi.mock("@/components/folders/FolderEditPanel", () => ({ FolderEditPanel: () => { h.folderEditPanels++; return null; } }));
vi.mock("./HostCard", () => ({
  default: (props: Record<string, unknown>) => { h.hostCardProps.push(props); return null; },
}));
vi.mock("./HostsToolbar", () => ({
  HomeToolbar: (p: Record<string, unknown>) => { h.toolbarProps = p; return null; },
}));
vi.mock("./TeamSessions", () => ({ TeamSessions: () => null }));
vi.mock("./RemoteDeviceSessions", () => ({ RemoteDeviceSessions: () => null }));
vi.mock("./SnippetPickerPanel", () => ({ SnippetPickerPanel: () => null }));
vi.mock("@/components/connections/ConnectionForm", () => ({
  default: (p: { placement?: unknown }) => { h.formProps.push({ kind: "ssh", placement: p.placement }); return null; },
}));
vi.mock("@/components/connections/SerialConnectionForm", () => ({
  default: (p: { placement?: unknown }) => { h.formProps.push({ kind: "serial", placement: p.placement }); return null; },
}));
vi.mock("@/components/shared/ConfirmModal", () => ({
  ConfirmModal: (props: Record<string, unknown>) => { h.confirmModals.push(props); return null; },
}));
vi.mock("@/components/shared/VaultCascadeModal", () => ({ VaultCascadeModal: () => null }));
vi.mock("@/components/shared/ClipboardPill", () => ({ ClipboardPill: () => null }));
vi.mock("@/components/shared/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("@/components/shared/AvatarTile", () => ({ AvatarTile: () => null }));
vi.mock("@/components/shared/ContextMenu", () => ({
  ContextMenu: () => null,
  useContextMenu: () => ({ pos: null, open: vi.fn(), close: vi.fn() }),
}));

vi.mock("@/hooks/useDragSelection", () => ({
  useDragSelection: () => ({
    selectedIdSet: new Set<string>(),
    selectionAreaRef: { current: null },
    itemAreaRef: { current: null },
    dragBox: null,
    handleItemSelect: vi.fn(),
    handleSelectionAreaMouseDown: vi.fn(),
    selectSingle: vi.fn(),
    setSelection: vi.fn(),
  }),
}));
vi.mock("@/hooks/useFolderNavigation", () => ({
  useFolderNavigation: (folders: unknown[]) => {
    h.navFolders = folders;
    return {
      folderPath: h.folderPath,
      activeFolderId: h.activeFolderId,
      ejectTargetFolderId: h.ejectTargetFolderId,
      visibleFolders: h.visibleFolders,
      navigateInto: vi.fn(),
      navigateTo: h.navigateTo,
      navigateToRoot: h.navigateToRoot,
      onFolderDeleted: vi.fn(),
    };
  },
}));
vi.mock("@/hooks/useListKeyNav", () => ({ useListKeyNav: () => ({ focusedId: null, setFocusedId: vi.fn() }) }));
vi.mock("@/hooks/usePageBulkActions", () => ({
  usePageBulkActions: (cfg: { onDelete: (ids: string[]) => void }) => { h.bulkOnDelete = cfg.onDelete; },
}));
vi.mock("@/hooks/useDragToFolder", () => ({
  useDragToFolder: ({ reorder, onDropToFolder }: { reorder?: typeof h.reorder; onDropToFolder: NonNullable<typeof h.onDropToFolder> }) => (h.reorder = reorder, h.onDropToFolder = onDropToFolder, {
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
  useScopedVaultId: () => null,
}));
vi.mock("@/hooks/useWritableVaultIds", () => ({ useDefaultVaultId: () => "personal" }));
vi.mock("@/hooks/usePermission", () => ({ usePermissions: () => h.can }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => h.connections }));
vi.mock("@/hooks/useAllFolders", () => ({ useAllFolders: () => h.folders }));

function selectorStore<T extends object>(state: T) {
  return Object.assign(<R,>(sel?: (s: T) => R) => (sel ? sel(state) : state), {
    getState: () => state,
    setState: () => {},
  });
}

vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: selectorStore({
    loadConnections: vi.fn(async () => {}),
    saveConnection: h.saveConnection,
    updateConnection: h.updateConnection,
    deleteConnection: vi.fn(async () => {}),
    renameTag: vi.fn(),
    deleteTag: vi.fn(),
  }),
  connectionToFormData: (c: Connection) => ({ ...c }),
}));
vi.mock("@/stores/folderStore", () => ({
  useFolderStore: selectorStore({
    loadFolders: vi.fn(async () => {}),
    saveFolder: h.saveFolder,
    updateFolder: h.updateFolder,
    deleteFolder: vi.fn(async () => {}),
    moveObjectsToFolder: vi.fn(async () => {}),
    moveFolder: vi.fn(async () => {}),
  }),
}));
vi.mock("@/stores/identityStore", () => ({
  useIdentityStore: selectorStore({
    get identities() { return h.identities; },
    loadIdentities: vi.fn(async () => {}),
    saveIdentity: vi.fn(async () => ({ id: "new-identity" })),
    updateIdentity: h.updateIdentity,
  }),
}));
vi.mock("@/stores/keyStore", () => ({
  useKeyStore: selectorStore({
    get keys() { return h.keys; },
    loadKeys: vi.fn(async () => {}),
    saveKey: vi.fn(async () => ({ id: "new-key" })),
    updateKey: h.updateKey,
  }),
}));
vi.mock("@/stores/sessionStore", () => ({
  useSessionStore: selectorStore({
    connect: vi.fn(), connectMany: vi.fn(), connectLocal: vi.fn(), connectSerialEphemeral: vi.fn(), sessions: [],
  }),
}));
vi.mock("@/stores/layoutStore", () => ({ useLayoutStore: selectorStore({ openSessions: vi.fn() }) }));
vi.mock("@/stores/uiStore", () => ({
  useUIStore: selectorStore({
    activeNav: "hosts",
    setOmniOpen: vi.fn(),
    setActiveNav: vi.fn(),
    homeLayoutMode: "grid",
    setHomeLayoutMode: vi.fn(),
    get homeSortMode() { return h.sortMode; },
    get homeAllFolders() { return h.allFolders; },
    setHomeAllFolders: vi.fn(),
    setHomeSortMode: vi.fn(),
    homePendingAction: null,
    setHomePendingAction: vi.fn(),
    openImportExport: vi.fn(),
  }),
}));
vi.mock("@/stores/vaultStore", () => ({
  useVaultStore: selectorStore({
    selectedVaultIds: ["personal"],
    get vaults() { return h.vaults; },
  }),
}));
vi.mock("@/stores/teamStore", () => ({ useTeamStore: selectorStore({ get teams() { return h.teams; } }) }));
vi.mock("@/stores/syncPrefsStore", () => ({
  useSyncPrefsStore: selectorStore({
    excludedIds: [], syncTypes: [], isObjectSynced: () => true, toggleExcluded: vi.fn(),
  }),
}));
vi.mock("@/services/vault", () => ({ storeSecret: vi.fn(async () => {}), getSecret: vi.fn(async () => null) }));
vi.mock("@/services/vaultObjectSecrets", () => ({
  moveWithSecrets: vi.fn(async (_k: string, _o: unknown, _t: string, update: () => Promise<unknown>) => {
    await update();
  }),
}));
vi.mock("@/services/teamVaultPermissions", () => ({ buildTeamVaultTransferPlan: () => ({ allowed: true }) }));
vi.mock("@/services/hostForm", () => ({ saveHostFromForm: vi.fn() }));

import HostsPage from "./HostsPage";
import { expectEachRefused, startPreview, stopPreview } from "@/test/preview";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { useConnectionStore } from "@/stores/connectionStore";
import { useFolderStore } from "@/stores/folderStore";

const settle = () => act(async () => { await runPaste(async () => {}); });

beforeEach(() => {
  vi.clearAllMocks();
  h.confirmModals = [];
  h.bulkOnDelete = null;
  h.connections = [];
  h.folders = [];
  h.identities = [];
  h.keys = [];
  h.vaults = [];
  h.teams = [];
  h.visibleFolders = [];
  h.folderCardProps = [];
  h.folderEditPanels = 0;
  h.hostCardProps = [];
  h.formProps = [];
  h.navFolders = [];
  h.folderPath = [];
  h.ejectTargetFolderId = null;
  h.activeFolderId = null;
  h.accessibleVaultIds = [];
  h.allFolders = false;
  h.sortMode = "name";
  h.cascades = [];
  h.can.mockReturnValue(true);
  h.saveFolder.mockImplementation(async (d: { name: string }) => folder(`new-${d.name}`, d as Partial<Folder>));
});
afterEach(() => {
  cleanup();
  stopPreview();
});

function lastModal(): Record<string, unknown> {
  return h.confirmModals[h.confirmModals.length - 1];
}

test("folder navigation is scoped to connection folders in accessible vaults", () => {
  h.accessibleVaultIds = ["personal"];
  h.folders = [
    folder("conn-personal"),
    folder("conn-team", { vault_id: "team-1" }),
    folder("kc-folder", { object_type: "keychain" }),
  ];
  render(<HostsPage />);

  expect((h.navFolders as Folder[]).map((f) => f.id)).toEqual(["conn-personal"]);
});

test("an empty connection list replaces the whole folder view with the empty state", () => {
  h.folderPath = [folder("child")];
  h.activeFolderId = "child";
  const { queryByText, getByText } = render(<HostsPage />);

  getByText("hosts.page.emptyState.title");
  expect(queryByText("hosts.page.all")).toBeNull();
});

test("the breadcrumb lists the root link plus every ancestor, the last one not a button", () => {
  h.connections = [conn("c1")];
  h.folderPath = [folder("parent", { name: "Parent" }), folder("child", { name: "Child" })];
  h.activeFolderId = "child";
  const { getByText } = render(<HostsPage />);

  getByText("hosts.page.all");
  expect(getByText("Parent").tagName).toBe("BUTTON");
  expect(getByText("Child").tagName).toBe("SPAN");

  act(() => { (getByText("Parent") as HTMLButtonElement).click(); });
  expect(h.navigateTo).toHaveBeenCalledWith(0);
});

test("the eject zone needs EDIT_FOLDERS on the folder being left", () => {
  h.connections = [conn("c1")];
  h.activeFolderId = "child";
  h.folderPath = [folder("child", { vault_id: "team-1" })];
  render(<HostsPage />).getByText("hosts.page.ejectRemoveFromFolder");
  cleanup();

  h.can.mockImplementation((permission: string) => permission !== "EDIT_FOLDERS");
  const { queryByText } = render(<HostsPage />);
  expect(queryByText("hosts.page.ejectRemoveFromFolder")).toBeNull();
});

test("the eject zone names the parent folder when there is one to move up to", () => {
  h.connections = [conn("c1")];
  h.activeFolderId = "child";
  h.folderPath = [folder("parent", { name: "Parent" }), folder("child")];
  h.ejectTargetFolderId = "parent";
  render(<HostsPage />).getByText('hosts.page.ejectMoveTo:{"name":"Parent"}');
});

const shownHosts = () => [...new Set(h.hostCardProps.map((p) => (p.connection as Connection).id))].sort();
const toolbar = () => h.toolbarProps as { onSearchChange: (v: string) => void; onAllFoldersChange?: (v: boolean) => void };

function filedHosts() {
  h.folders = [folder("berlin", { name: "Berlin", parent_folder_id: "customers" }), folder("customers", { name: "Customers" })];
  h.visibleFolders = [folder("customers", { name: "Customers" })];
  h.connections = [conn("loose", { name: "web-0" }), conn("filed", { name: "web-1", folder_id: "customers" }), conn("nested", { name: "web-2", folder_id: "berlin" })];
}

test("the top level lists unfoldered hosts, and with the switch on those of every folder with its name", () => {
  filedHosts();
  render(<HostsPage />);
  expect(shownHosts()).toEqual(["loose"]);
  cleanup();

  h.hostCardProps = [];
  h.allFolders = true;
  render(<HostsPage />);
  expect(shownHosts()).toEqual(["filed", "loose", "nested"]);
  expect(h.folderCardProps.map((p) => (p.folder as Folder).id)).toContain("customers");
  expect(hostCard("nested").folder).toEqual({ name: "Berlin", path: "Customers / Berlin" });
  expect(hostCard("loose").folder).toBeUndefined();
});

test("inside a folder the switch changes nothing and is not offered", () => {
  filedHosts();
  h.allFolders = true;
  h.activeFolderId = "customers";
  render(<HostsPage />);
  expect(shownHosts()).toEqual(["filed"]);
  expect(hostCard("filed").folder).toBeUndefined();
  expect(toolbar().onAllFoldersChange).toBeUndefined();
});

test("hosts of several folders listed together cannot be reordered, folders still can", () => {
  filedHosts();
  h.sortMode = "custom";
  h.allFolders = true;
  render(<HostsPage />);
  expect(h.reorder?.blockedReason("hosts", ["loose"])).toBe("hosts.toolbar.allFoldersReorder");
  expect(h.reorder?.blockedReason("folders", ["customers"])).toBeNull();
  cleanup();

  h.activeFolderId = "customers";
  render(<HostsPage />);
  expect(h.reorder?.blockedReason("hosts", ["filed"])).toBeNull();
});

test("the switch is offered only where there are folders", () => {
  h.connections = [conn("loose")];
  render(<HostsPage />);
  expect(toolbar().onAllFoldersChange).toBeUndefined();
  cleanup();

  filedHosts();
  render(<HostsPage />);
  expect(toolbar().onAllFoldersChange).toBeTypeOf("function");
});

test("searching at the top level finds hosts in every folder, inside a folder only its own", () => {
  filedHosts();
  render(<HostsPage />);
  h.hostCardProps = [];
  act(() => toolbar().onSearchChange("web-2"));
  expect(shownHosts()).toEqual(["nested"]);
  expect(hostCard("nested").folder).toEqual({ name: "Berlin", path: "Customers / Berlin" });
  cleanup();

  h.hostCardProps = [];
  h.activeFolderId = "customers";
  render(<HostsPage />);
  h.hostCardProps = [];
  act(() => toolbar().onSearchChange("web-2"));
  expect(shownHosts()).toEqual([]);
});

test("filtering by tag at the top level finds hosts in every folder, inside a folder only its own", () => {
  filedHosts();
  (h.connections as Connection[])[2].tags = ["prod"];
  const filterByProd = () => {
    render(<HostsPage />);
    h.hostCardProps = [];
    act(() => { (h.toolbarProps.onTagFilterChange as (tags: string[]) => void)(["prod"]); });
  };
  filterByProd();
  expect(shownHosts()).toEqual(["nested"]);
  expect(hostCard("nested").folder).toEqual({ name: "Berlin", path: "Customers / Berlin" });
  cleanup();

  h.activeFolderId = "customers";
  filterByProd();
  expect(shownHosts()).toEqual([]);
});

test("a host deleted together with its folder goes with the folder, unless another vault holds it", async () => {
  filedHosts();
  h.accessibleVaultIds = ["personal", "team-1"];
  h.connections.push(conn("foreign", { folder_id: "customers", vault_id: "team-1" }));
  vi.mocked(useFolderStore.getState().deleteFolder).mockImplementationOnce(async () => {
    h.connections = (h.connections as Connection[]).filter((c) => !c.folder_id || c.vault_id === "team-1");
  });
  render(<HostsPage />);
  act(() => { h.bulkOnDelete!(["customers", "nested", "foreign", "loose"]); });
  await act(async () => { (lastModal().onConfirm as () => void)(); });
  expect(useFolderStore.getState().deleteFolder).toHaveBeenCalledWith("customers");
  expect(vi.mocked(useConnectionStore.getState().deleteConnection).mock.calls).toEqual([["foreign"], ["loose"]]);
});

test("a host dropped on the folder it is already in stays as it is", async () => {
  filedHosts();
  h.allFolders = true;
  render(<HostsPage />);
  await act(() => h.onDropToFolder!(["filed"], "customers"));
  expect(useFolderStore.getState().moveObjectsToFolder).not.toHaveBeenCalled();
  await act(() => h.onDropToFolder!(["filed", "loose"], "customers"));
  expect(useFolderStore.getState().moveObjectsToFolder).toHaveBeenCalledWith(["loose"], "connection", "customers");
});

test("with no folders left a switch still on does not block reordering", () => {
  h.connections = [conn("loose")];
  h.sortMode = "custom";
  h.allFolders = true;
  render(<HostsPage />);
  expect(h.reorder?.blockedReason("hosts", ["loose"])).toBeNull();
});

test("moving a folder to a vault carries the whole subtree plus each connection's key and identity", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.folders = [folder("root"), folder("mid", { parent_folder_id: "root" }), folder("leaf", { parent_folder_id: "mid" })];
  h.keys = [key("k1", { name: "Key One" })];
  h.identities = [identity("i1", { name: "Ident One", key_id: "k1" })];
  h.connections = [
    conn("c-root", { folder_id: "root", identity_id: "i1" }),
    conn("c-leaf", { folder_id: "leaf" }),
    conn("c-outside"),
  ];
  h.visibleFolders = [folder("root")];
  render(<HostsPage />);

  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  act(() => { (card.onMoveToVault as (v: string) => void)("team-1"); });
  await settle();

  const cascade = h.cascades[0];
  expect(cascade.targetVaultName).toBe("Team One");
  expect(cascade.cascade.map(({ type, label, action }) => ({ type, label, action }))).toEqual([
    { type: "identity", label: "Ident One", action: "move" },
    { type: "key", label: "Key One", action: "move" },
  ]);
  expect(h.updateFolder.mock.calls.map((c) => c[0])).toEqual(["root", "mid", "leaf"]);
  expect(h.updateKey).toHaveBeenCalledWith("k1", expect.objectContaining({ vault_id: "team-1" }));
  expect(h.updateIdentity).toHaveBeenCalledWith("i1", expect.objectContaining({ vault_id: "team-1", key_id: "k1" }));
  expect(h.updateConnection.mock.calls.map((c) => c[0])).toEqual(["c-root", "c-leaf"]);
});

test("a linked key or identity already in the target vault is left out of the cascade", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.folders = [folder("root")];
  h.keys = [key("k1", { name: "Key One", vault_id: "team-1" })];
  h.identities = [identity("i1", { name: "Ident One", key_id: "k1", vault_id: "team-1" })];
  h.connections = [conn("c-root", { folder_id: "root", identity_id: "i1" })];
  h.visibleFolders = [folder("root")];
  render(<HostsPage />);

  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  act(() => { (card.onMoveToVault as (v: string) => void)("team-1"); });
  await settle();

  expect(h.cascades[0].cascade).toEqual([]);
});

test("copying a folder to a vault recreates the subtree parents first", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.folders = [folder("root"), folder("mid", { parent_folder_id: "root" })];
  h.connections = [conn("c-mid", { folder_id: "mid" })];
  h.visibleFolders = [folder("root")];
  render(<HostsPage />);

  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  act(() => { (card.onCopyToVault as (v: string) => void)("team-1"); });
  await settle();
  expect(h.saveFolder.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual(["root", "mid"]);
  expect((h.saveFolder.mock.calls[1][0] as { parent_folder_id: string }).parent_folder_id).toBe("new-root");
});

test("an unlinked team is offered as a vault target alongside the linked vaults", () => {
  h.connections = [conn("c1")];
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Linked" }];
  h.teams = [{ id: "team-1", name: "Linked team" }, { id: "team-2", name: "Unlinked team" }];
  h.folders = [folder("root")];
  h.visibleFolders = [folder("root")];
  render(<HostsPage />);

  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  expect(card.vaults).toEqual([
    { id: "team-1", name: "Linked" },
    { id: "team-2", name: "Unlinked team" },
  ]);
});

test("the folder delete confirmation counts every host nested under it", () => {
  h.folders = [folder("root"), folder("mid", { parent_folder_id: "root" }), folder("empty")];
  h.connections = [conn("c-mid", { folder_id: "mid" }), conn("c-out")];
  h.visibleFolders = [folder("root"), folder("empty")];
  render(<HostsPage />);

  const root = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  act(() => { (root.onDelete as (f: Folder) => void)(folder("root")); });
  expect(lastModal().message).toBe('hosts.page.confirmDeleteFolder.message:{"count":1}');

  const empty = h.folderCardProps.find((p) => (p.folder as Folder).id === "empty")!;
  act(() => { (empty.onDelete as (f: Folder) => void)(folder("empty")); });
  expect(lastModal().message).toBe("hosts.page.confirmDeleteFolder.messageEmpty");
});

test("a bulk delete over a folder warns about the hosts that go down with it", () => {
  h.folders = [folder("root")];
  h.connections = [conn("c-in", { folder_id: "root" }), conn("c-sel")];
  render(<HostsPage />);

  act(() => { h.bulkOnDelete!(["root", "c-sel"]); });
  expect(lastModal().message).toBe(
    'hosts.page.confirmDelete.message:{"count":2} hosts.page.confirmDelete.folderCascade:{"count":1}',
  );
});

test("a host selected alongside its folder is not counted twice in the delete warning", () => {
  h.folders = [folder("root")];
  h.connections = [conn("c-in", { folder_id: "root" })];
  render(<HostsPage />);

  act(() => { h.bulkOnDelete!(["root", "c-in"]); });
  expect(lastModal().message).toBe('hosts.page.confirmDelete.message:{"count":2}');
});

test("an empty folder stays listed when the vault has no hosts", () => {
  h.folders = [folder("empty")];
  h.visibleFolders = h.folders;
  render(<HostsPage />);
  expect(h.folderCardProps.map((p) => (p.folder as Folder).id)).toContain("empty");
});

const PER_HOST = {
  proxy: { mode: "socks5" as const, host: "bastion.corp", port: 1080, username: "u" },
  keepalive_preset: "aggressive" as Connection["keepalive_preset"],
  persist_session: true,
  notes: "rack 4",
};

function hostCard(id: string): Record<string, unknown> {
  const cards = h.hostCardProps.filter((p) => (p.connection as Connection).id === id);
  return cards[cards.length - 1];
}

test("moving or copying a host to another vault keeps its proxy and other per-host settings", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.connections = [conn("c1", { name: "Web", ...PER_HOST })];
  render(<HostsPage />);

  act(() => { (hostCard("c1").onMoveToVault as (c: Connection, v: string) => void)(h.connections[0] as Connection, "team-1"); });
  await settle();
  expect(h.updateConnection).toHaveBeenCalledWith("c1", expect.objectContaining({ ...PER_HOST, vault_id: "team-1" }));

  act(() => { (hostCard("c1").onCopyToVault as (c: Connection, v: string) => void)(h.connections[0] as Connection, "team-1"); });
  await settle();
  expect(h.saveConnection).toHaveBeenCalledWith(expect.objectContaining({ ...PER_HOST, name: "Web", vault_id: "team-1" }));
});

test("moving or copying a folder to another vault keeps each host's proxy and other per-host settings", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.folders = [folder("root")];
  h.connections = [conn("c-root", { folder_id: "root", ...PER_HOST })];
  h.visibleFolders = [folder("root")];
  render(<HostsPage />);
  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;

  act(() => { (card.onMoveToVault as (v: string) => void)("team-1"); });
  await settle();
  expect(h.updateConnection).toHaveBeenCalledWith("c-root", expect.objectContaining({ ...PER_HOST, vault_id: "team-1" }));

  act(() => { (card.onCopyToVault as (v: string) => void)("team-1"); });
  await settle();
  expect(h.saveConnection).toHaveBeenCalledWith(
    expect.objectContaining({ ...PER_HOST, folder_id: "new-root", vault_id: "team-1" }),
  );
});

const lastForm = () => h.formProps[h.formProps.length - 1];

test("a new host started inside a folder is placed in that folder and its vault (#776)", () => {
  h.connections = [conn("c1")];
  h.folders = [folder("child", { vault_id: "team-1" })];
  h.folderPath = [folder("child", { vault_id: "team-1" })];
  h.activeFolderId = "child";
  const { getByText } = render(<HostsPage />);

  act(() => { (getByText("hosts.toolbar.newHost") as HTMLButtonElement).click(); });
  expect(lastForm()).toEqual({ kind: "ssh", placement: { folderId: "child", vaultId: "team-1" } });
});

test("a new serial host started inside a folder is placed there too", () => {
  h.connections = [conn("c1")];
  h.folders = [folder("child")];
  h.folderPath = [folder("child")];
  h.activeFolderId = "child";
  render(<HostsPage />);

  act(() => { (h.toolbarProps.onCreateSerial as () => void)(); });
  expect(lastForm()).toEqual({ kind: "serial", placement: { folderId: "child", vaultId: "personal" } });
});

test("a new host started at the root has no placement", () => {
  h.connections = [conn("c1")];
  h.activeFolderId = null;
  render(<HostsPage />);

  act(() => { (h.toolbarProps.onCreateHost as () => void)(); });
  expect(lastForm()).toEqual({ kind: "ssh", placement: undefined });
});

test("a folder in a vault the user cannot add hosts to is not used as the placement", () => {
  h.connections = [conn("c1")];
  h.folders = [folder("child", { vault_id: "team-1" })];
  h.folderPath = [folder("child", { vault_id: "team-1" })];
  h.activeFolderId = "child";
  h.can.mockImplementation((_p: string, vaultId: string) => vaultId !== "team-1");
  render(<HostsPage />);

  act(() => { (h.toolbarProps.onCreateHost as () => void)(); });
  expect(lastForm()).toEqual({ kind: "ssh", placement: undefined });
});

test("a new folder created inside a team folder lands in that team's vault (#816)", async () => {
  h.connections = [conn("c1")];
  h.folders = [folder("child", { vault_id: "team-1" })];
  h.folderPath = [folder("child", { vault_id: "team-1" })];
  h.activeFolderId = "child";
  render(<HostsPage />);

  await act(async () => { (h.toolbarProps.onCreateFolder as () => void)(); });
  expect(h.saveFolder).toHaveBeenCalledWith(expect.objectContaining({ parent_folder_id: "child", vault_id: "team-1" }));
});

test("New folder is greyed out inside a folder whose vault the user cannot edit folders in", () => {
  h.connections = [conn("c1")];
  h.folders = [folder("child", { vault_id: "team-1" })];
  h.folderPath = [folder("child", { vault_id: "team-1" })];
  h.activeFolderId = "child";
  h.can.mockImplementation((p: string, vaultId: string) => !(p === "EDIT_FOLDERS" && vaultId === "team-1"));
  render(<HostsPage />);

  expect(h.toolbarProps.newFolderBlocked).toBe("folders.noPermissionCreate");
});

test("host and folder actions refuse while previewing a member and open why for the item", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.connections = [conn("c1")];
  h.folders = [folder("root")];
  h.visibleFolders = [folder("root")];
  render(<HostsPage />);
  startPreview();
  const host = h.hostCardProps[h.hostCardProps.length - 1];
  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  const c1 = h.connections[0] as Connection;
  const hostTarget = { type: "connection" as const, objectId: "c1" };
  const folderTarget = { type: "folder" as const, objectId: "root" };

  await expectEachRefused([
    ["edit host", () => (host.onEdit as (c: Connection) => void)(c1), hostTarget],
    ["connect", () => (host.onConnect as (c: Connection) => Promise<void>)(c1), hostTarget],
    ["delete host", () => (host.onDelete as (id: string) => void)("c1"), hostTarget],
    ["duplicate host", () => (host.onDuplicate as (c: Connection) => Promise<void>)(c1), hostTarget],
    ["move host to vault", () => (host.onMoveToVault as (c: Connection, v: string) => void)(c1, "team-1"), hostTarget],
    ["copy host to vault", () => (host.onCopyToVault as (c: Connection, v: string) => void)(c1, "team-1"), hostTarget],
    ["edit folder", () => (card.onEdit as () => void)(), folderTarget],
    ["move folder to vault", () => (card.onMoveToVault as (v: string) => void)("team-1"), folderTarget],
    ["copy folder to vault", () => (card.onCopyToVault as (v: string) => void)("team-1"), folderTarget],
    ["new host", () => (h.toolbarProps.onCreateHost as () => void)(), undefined],
    ["new folder", () => (h.toolbarProps.onCreateFolder as () => void)(), undefined],
  ]);

  await settle();
  expect(h.formProps).toEqual([]);
  expect(h.folderEditPanels).toBe(0);
  expect(h.cascades).toEqual([]);
  for (const write of [h.saveFolder, h.saveConnection, h.updateFolder, h.updateConnection]) {
    expect(write).not.toHaveBeenCalled();
  }
  expect(useSessionStore.getState().connect).not.toHaveBeenCalled();
  expect(useUIStore.getState().setActiveNav).not.toHaveBeenCalled();
  expect(useConnectionStore.getState().deleteConnection).not.toHaveBeenCalled();
});
