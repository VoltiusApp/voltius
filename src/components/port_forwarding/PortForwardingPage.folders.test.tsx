import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import type { Folder, PortForwardingRule } from "@/types";
import type { CascadeEntry } from "@/services/vaultClipboard";
import { runPaste } from "@/services/vaultClipboard";

function folder(id: string, over: Partial<Folder> = {}): Folder {
  return { id, name: id, created_at: "", object_type: "port_forwarding", vault_id: "personal", updated_at: "", clocks: {}, ...over } as Folder;
}
function rule(id: string, over: Partial<PortForwardingRule> = {}): PortForwardingRule {
  return {
    id, name: id, local_port: 8080, remote_port: 80, remote_host: "localhost",
    tunnel_type: "local", bind_host: "127.0.0.1", target_host: "127.0.0.1",
    connection_ids: [], vault_id: "personal", created_at: "", updated_at: "", clocks: {},
    ...over,
  } as PortForwardingRule;
}

const h = vi.hoisted(() => ({
  rules: [] as unknown[],
  folders: [] as unknown[],
  vaults: [] as unknown[],
  visibleFolders: [] as unknown[],
  folderCardProps: [] as Record<string, unknown>[],
  ruleCardProps: [] as Record<string, unknown>[],
  panels: [] as string[],
  duplicateRule: vi.fn(async () => {}),
  navFolders: [] as unknown[],
  folderPath: [] as unknown[],
  toolbarProps: {} as Record<string, unknown>,
  ejectTargetFolderId: null as string | null,
  isDragging: false,
  activeFolderId: null as string | null,
  accessibleVaultIds: [] as string[],
  cascades: [] as { targetVaultName: string; mode: string; cascade: CascadeEntry[] }[],
  navigateTo: vi.fn(),
  navigateToRoot: vi.fn(),
  updateFolder: vi.fn(async (_id: string, _data?: unknown) => {}),
  saveFolder: vi.fn(),
  updateRule: vi.fn(async (_id: string, _data?: unknown) => {}),
  createRule: vi.fn(async (_id: string, _data?: unknown) => {}),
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
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

vi.mock("@/components/shared/SidePanelLayout", () => ({
  SidePanelLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/shared/DragSelectSurface", () => ({
  DragSelectSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/folders/FolderCard", () => ({
  FolderCard: (props: Record<string, unknown>) => { h.folderCardProps.push(props); return null; },
}));
vi.mock("@/components/folders/FolderEditPanel", () => ({ FolderEditPanel: () => { h.panels.push("folder"); return null; } }));
vi.mock("./PortForwardingToolbar", () => ({
  PortForwardingToolbar: (props: Record<string, unknown>) => { h.toolbarProps = props; return null; },
}));
vi.mock("./ActiveTunnelsSection", () => ({ ActiveTunnelsSection: () => <div data-test-active-tunnels /> }));
vi.mock("./RuleCard", () => ({ RuleCard: (p: Record<string, unknown>) => { h.ruleCardProps.push(p); return null; } }));
vi.mock("./RuleForm", () => ({ RuleForm: () => { h.panels.push("rule"); return null; } }));
vi.mock("@/components/shared/ConfirmModal", () => ({
  ConfirmModal: (props: Record<string, unknown>) => { h.confirmModals.push(props); return null; },
}));
vi.mock("@/components/shared/VaultCascadeModal", () => ({ VaultCascadeModal: () => null }));
vi.mock("@/components/shared/ClipboardPill", () => ({ ClipboardPill: () => null }));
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
  useDragToFolder: () => ({
    isDragging: h.isDragging,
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
vi.mock("@/hooks/useRuleTunnels", () => ({
  useRuleTunnels: () => ({
    runningRuleCount: { active: 0, error: 0 },
    statusFor: () => ({ status: "inactive", isActive: false, statusLabel: "", isBusy: false, webUrl: null }),
    startRule: vi.fn(),
    stopRule: vi.fn(),
  }),
}));
vi.mock("@/hooks/useAccessibleVaultIds", () => ({
  useAccessibleVaultIds: () => h.accessibleVaultIds,
  useScopedVaultId: () => null,
}));
vi.mock("@/hooks/useWritableVaultIds", () => ({ useDefaultVaultId: () => "personal" }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => [] }));
vi.mock("@/hooks/usePermission", () => ({ usePermissions: () => h.can }));
vi.mock("@/hooks/useAllPortForwardingRules", () => ({ useAllPortForwardingRules: () => h.rules }));
vi.mock("@/hooks/useAllFolders", () => ({ useAllFolders: () => h.folders }));

function selectorStore<T extends object>(state: T) {
  return Object.assign(<R,>(sel?: (s: T) => R) => (sel ? sel(state) : state), {
    getState: () => state,
    setState: () => {},
  });
}

vi.mock("@/stores/portForwardingStore", () => ({
  usePortForwardingStore: selectorStore({
    loadRules: vi.fn(async () => {}),
    createRule: h.createRule,
    updateRule: h.updateRule,
    deleteRule: vi.fn(async () => {}),
    duplicateRule: h.duplicateRule,
    moveRuleFolder: vi.fn(async () => {}),
    get rules() { return h.rules; },
  }),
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
vi.mock("@/stores/uiStore", () => ({
  useUIStore: selectorStore({
    activeNav: "port-forwarding",
    setOmniOpen: vi.fn(),
    portForwardingLayoutMode: "list",
    setPortForwardingLayoutMode: vi.fn(),
    portForwardingSortMode: "name-asc",
    setPortForwardingSortMode: vi.fn(),
    portForwardingPendingAction: null,
    setPortForwardingPendingAction: vi.fn(),
    openImportExport: vi.fn(),
  }),
}));
vi.mock("@/stores/vaultStore", () => ({
  useVaultStore: selectorStore({
    selectedVaultIds: ["personal"],
    get vaults() { return h.vaults; },
  }),
}));

import { PortForwardingPage } from "./PortForwardingPage";
import { callProp, expectEachRefused, startPreview, stopPreview } from "@/test/preview";
import { PreviewContentScope } from "@/components/preview/PreviewScope";

const settle = () => act(async () => { await runPaste(async () => {}); });

beforeEach(() => {
  vi.clearAllMocks();
  h.confirmModals = [];
  h.bulkOnDelete = null;
  h.rules = [];
  h.folders = [];
  h.vaults = [];
  h.visibleFolders = [];
  h.folderCardProps = [];
  h.ruleCardProps = [];
  h.panels = [];
  h.navFolders = [];
  h.folderPath = [];
  h.ejectTargetFolderId = null;
  h.isDragging = false;
  h.activeFolderId = null;
  h.accessibleVaultIds = [];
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

test("folder navigation is scoped to port_forwarding folders in accessible vaults", () => {
  h.accessibleVaultIds = ["personal"];
  h.folders = [
    folder("pf-personal"),
    folder("pf-team", { vault_id: "team-1" }),
    folder("conn-folder", { object_type: "connection" }),
  ];
  render(<PortForwardingPage />);

  expect((h.navFolders as Folder[]).map((f) => f.id)).toEqual(["pf-personal"]);
});

test("with no accessible vault ids every port_forwarding folder is in scope", () => {
  h.folders = [folder("a"), folder("b", { vault_id: "team-1" })];
  render(<PortForwardingPage />);

  expect((h.navFolders as Folder[]).map((f) => f.id)).toEqual(["a", "b"]);
});

test("the breadcrumb lists the root link plus every ancestor, the last one not a button", () => {
  h.folderPath = [folder("parent", { name: "Parent" }), folder("child", { name: "Child" })];
  h.activeFolderId = "child";
  const { container, getByText } = render(<PortForwardingPage />);

  getByText("portForwarding.page.all");
  const crumbButton = getByText("Parent");
  expect(crumbButton.tagName).toBe("BUTTON");
  expect(getByText("Child").tagName).toBe("SPAN");

  act(() => { (crumbButton as HTMLButtonElement).click(); });
  expect(h.navigateTo).toHaveBeenCalledWith(0);

  act(() => { (getByText("portForwarding.page.all") as HTMLButtonElement).click(); });
  expect(h.navigateToRoot).toHaveBeenCalled();
  expect(container.textContent).toContain("/");
});

test("no breadcrumb at the root", () => {
  const { queryByText } = render(<PortForwardingPage />);
  expect(queryByText("portForwarding.page.all")).toBeNull();
});

test("the eject zone appears only inside a folder and names the parent when there is one", () => {
  const { queryByText } = render(<PortForwardingPage />);
  expect(queryByText("portForwarding.page.ejectRemoveFromFolder")).toBeNull();
  cleanup();

  h.activeFolderId = "child";
  h.folderPath = [folder("child")];
  const inFolder = render(<PortForwardingPage />);
  inFolder.getByText("portForwarding.page.ejectRemoveFromFolder");
  cleanup();

  h.folderPath = [folder("parent", { name: "Parent" }), folder("child")];
  h.ejectTargetFolderId = "parent";
  const nested = render(<PortForwardingPage />);
  nested.getByText('portForwarding.page.ejectMoveTo:{"name":"Parent"}');
});

test("moving a folder to a vault cascades over the whole subtree, parents before children", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.folders = [folder("root"), folder("mid", { parent_folder_id: "root" }), folder("leaf", { parent_folder_id: "mid" })];
  h.rules = [rule("r-root", { folder_id: "root" }), rule("r-leaf", { folder_id: "leaf" }), rule("r-outside")];
  h.visibleFolders = [folder("root")];
  render(<PortForwardingPage />);

  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  act(() => { (card.onMoveToVault as (v: string) => void)("team-1"); });
  await settle();

  expect(h.cascades[0]).toMatchObject({ targetVaultName: "Team One", mode: "cut", cascade: [] });
  expect(h.updateFolder.mock.calls.map((c) => c[0])).toEqual(["root", "mid", "leaf"]);
  expect(h.updateFolder.mock.calls.every((c) => (c[1] as { vault_id: string }).vault_id === "team-1")).toBe(true);
  expect(h.updateRule.mock.calls.map((c) => c[0])).toEqual(["r-root", "r-leaf"]);
});

test("copying a folder to a vault recreates the subtree and re-parents the rules", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.folders = [folder("root"), folder("mid", { parent_folder_id: "root" })];
  h.rules = [rule("r-mid", { folder_id: "mid" })];
  h.visibleFolders = [folder("root")];
  render(<PortForwardingPage />);

  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  act(() => { (card.onCopyToVault as (v: string) => void)("team-1"); });
  await settle();
  expect(h.saveFolder.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual(["root", "mid"]);
  expect((h.saveFolder.mock.calls[1][0] as { parent_folder_id: string }).parent_folder_id).toBe("new-root");
  expect(h.createRule.mock.calls[0][0]).toMatchObject({ folder_id: "new-mid", vault_id: "team-1" });
});

test("the vault targets offered on a folder exclude its own vault, and personal is always present", () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.folders = [folder("root")];
  h.visibleFolders = [folder("root")];
  render(<PortForwardingPage />);

  const card = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  expect((card.vaults as { id: string; name: string }[])).toEqual([{ id: "team-1", name: "Team One" }]);
});

test("the folder delete confirmation counts every rule nested under it", () => {
  h.folders = [folder("root"), folder("mid", { parent_folder_id: "root" }), folder("empty")];
  h.rules = [rule("r-mid", { folder_id: "mid" }), rule("r-out")];
  h.visibleFolders = [folder("root"), folder("empty")];
  render(<PortForwardingPage />);

  const root = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  act(() => { (root.onDelete as (f: Folder) => void)(folder("root")); });
  expect(lastModal().message).toBe('portForwarding.page.confirmDeleteFolder.message:{"count":1}');

  const empty = h.folderCardProps.find((p) => (p.folder as Folder).id === "empty")!;
  act(() => { (empty.onDelete as (f: Folder) => void)(folder("empty")); });
  expect(lastModal().message).toBe("portForwarding.page.confirmDeleteFolder.messageEmpty");
});

test("a new folder created inside a team folder lands in that team's vault (#816)", async () => {
  h.folderPath = [folder("child", { vault_id: "team-1" })];
  h.activeFolderId = "child";
  render(<PortForwardingPage />);

  await act(async () => { (h.toolbarProps.onNewFolder as () => void)(); });
  expect(h.saveFolder).toHaveBeenCalledWith(expect.objectContaining({ parent_folder_id: "child", vault_id: "team-1" }));
});

test("New folder is greyed out inside a folder whose vault the user cannot edit folders in", () => {
  h.folderPath = [folder("child", { vault_id: "team-1" })];
  h.activeFolderId = "child";
  h.can.mockImplementation((p: string, vaultId: string) => !(p === "EDIT_FOLDERS" && vaultId === "team-1"));
  render(<PortForwardingPage />);

  expect(h.toolbarProps.newFolderBlocked).toBe("folders.noPermissionCreate");
});

test("rule and folder actions refuse while previewing a member and open why for the item", async () => {
  h.vaults = [{ id: "v-team", teamId: "team-1", name: "Team One" }];
  h.rules = [rule("r1")];
  h.folders = [folder("root")];
  h.visibleFolders = [folder("root")];
  render(<PortForwardingPage />);
  startPreview();
  const card = h.ruleCardProps[h.ruleCardProps.length - 1];
  const folderCard = h.folderCardProps.find((p) => (p.folder as Folder).id === "root")!;
  const r1 = h.rules[0] as PortForwardingRule;
  const ruleTarget = { type: "port_forwarding_rule" as const, objectId: "r1" };
  const folderTarget = { type: "folder" as const, objectId: "root" };

  await expectEachRefused([
    ["edit rule", callProp(card, "onEdit", r1), ruleTarget],
    ["duplicate rule", callProp(card, "onDuplicate", "r1"), ruleTarget],
    ["delete rule", callProp(card, "onDelete", "r1"), ruleTarget],
    ["move rule to vault", callProp(card, "onMoveToVault", r1, "team-1"), ruleTarget],
    ["copy rule to vault", callProp(card, "onCopyToVault", r1, "team-1"), ruleTarget],
    ["edit folder", callProp(folderCard, "onEdit"), folderTarget],
    ["move folder to vault", callProp(folderCard, "onMoveToVault", "team-1"), folderTarget],
    ["copy folder to vault", callProp(folderCard, "onCopyToVault", "team-1"), folderTarget],
    ["new rule", callProp(h.toolbarProps, "onNewRule"), undefined],
    ["new folder", callProp(h.toolbarProps, "onNewFolder"), undefined],
  ]);

  await settle();
  expect(h.panels).toEqual([]);
  expect(h.cascades).toEqual([]);
  expect(h.confirmModals).toEqual([]);
  for (const write of [h.createRule, h.updateRule, h.duplicateRule, h.saveFolder, h.updateFolder]) {
    expect(write).not.toHaveBeenCalled();
  }
});

test("active_tunnels_are_hidden_while_previewing_and_shown_outside", () => {
  const tunnels = () => document.querySelector("[data-test-active-tunnels]");
  startPreview();
  render(<PreviewContentScope><PortForwardingPage /></PreviewContentScope>);
  expect(tunnels()).toBeNull();
  cleanup();
  stopPreview();
  render(<PreviewContentScope><PortForwardingPage /></PreviewContentScope>);
  expect(tunnels()).not.toBeNull();
});
