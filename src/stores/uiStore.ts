import { create, createStore, type StateCreator } from "zustand";
import { scopedStore } from "./workspaceWindowScope";
import { persist } from "zustand/middleware";
import type { EnrollmentTokenParts } from "@/services/enrollment/enrollmentToken";
import { pushSettingsChange, settingsStamp } from "./remoteApplyGuard";
import { connectionTarget, refuseWhilePreviewing, targetOf } from "@/services/previewGuard";
import { pendingConnectionId, type PendingPair } from "@/services/sftpPairs";
import type { TeamObjectType } from "@/services/teamObjects";
import type { NavItem, PageNavItem } from "./navItems";

import type { SortMode } from "@/utils/sortMode";

export type { NavItem, PageNavItem };

const navTo = (nav: NavItem) => (nav === "terminal" ? { activeNav: nav } : { activeNav: nav, lastPageNav: nav });
const pageTo = (nav: PageNavItem) => ({ ...navTo(nav), homeView: false, sftpPanelOpen: false });

export interface PluginBrowseRequest { query?: string; tag?: string }

export type BuiltinRightPanelSection = "snippets" | "history" | "notes" | "themes" | "ports" | "sftp";
/** Widened to allow plugin-contributed section IDs (prefixed with "plugin:") */
export type RightPanelSection = BuiltinRightPanelSection | (string & {});
/**
 * The list, not the union, is the source of truth: a deep link has to check a
 * section id it received from outside, and a type alone cannot be checked at
 * runtime.
 */
export const SETTINGS_SECTIONS = ["appearance", "account", "sync", "plugins", "integrations", "terminal", "sftp", "portForwarding", "hosts", "devices", "shortcuts", "diagnostics", "about"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const NO_SETTINGS_FILTER = { settingsQuery: "", settingsChangedOnly: false };

export function isSettingsSection(value: string): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

export type LayoutMode = "grid" | "list";
export type { SortMode };
export type KeysDrawerTab = "nav" | "edit" | "fn" | "panels" | "system";

export const MIN_UI_SCALE = 0.75;
export const MAX_UI_SCALE = 1.5;

export function clampUiScale(value: number): number {
  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, Number.isFinite(value) ? value : 1));
}

export const MIN_TERMINAL_FONT_SIZE = 8;
export const MAX_TERMINAL_FONT_SIZE = 32;

export function clampTerminalFontSize(value: number): number {
  return Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(value)));
}

export const RIGHT_PANEL_WIDTH = { default: 300, min: 300, max: 560 } as const;

export function clampWidth(value: number, range: { default: number; min: number; max: number }): number {
  const width = Number.isFinite(value) ? Math.round(value) : range.default;
  return Math.min(range.max, Math.max(range.min, width));
}

export function clampRightPanelWidth(value: number): number {
  return clampWidth(value, RIGHT_PANEL_WIDTH);
}

export const SIDE_TAB_RAIL_WIDTH = { default: 224, min: 150, max: 360 } as const;

export function clampSideTabWidth(value: number): number {
  return clampWidth(value, SIDE_TAB_RAIL_WIDTH);
}

export const HOST_TREE_WIDTH = { default: 264, min: 200, max: 480 } as const;

export interface DatabaseLayout {
  explorerWidth: number;
  editorRatio: number;
}

export const DATABASE_LAYOUT_DEFAULT: DatabaseLayout = { explorerWidth: 300, editorRatio: 0.35 };

export type DbResultsLayout = "cards" | "table";

export type ImportExportSection = "vaults" | "user-data";

/** Monotonic counter for import/export modal opens — drives a fresh remount per invocation. */
let ieNonce = 0;

export type ImportExportModalState = {
  open: boolean;
  mode: "import" | "export";
  section: ImportExportSection;
  preselectedTypes?: string[];
  /** Single-item export: one entity of a handler key (e.g. { key: "keys", id }). */
  single?: { key: string; id: string };
  /** Bulk export: handler key → selected ids (e.g. { connections: [...] }). */
  bulk?: Partial<Record<string, string[]>>;
  source?: string;
  autoTrigger?: boolean;
  /** Bumped on every open() call so the modal can force a fresh mount per invocation. */
  nonce?: number;
};
export type ImportExportOpenOpts = {
  section?: ImportExportSection;
  preselectedTypes?: string[];
  single?: { key: string; id: string };
  bulk?: Partial<Record<string, string[]>>;
  source?: string;
  autoTrigger?: boolean;
};

export type HomePendingAction = { action: "create" } | { action: "edit"; id: string } | null;
export type SnippetsPendingAction = { action: "create" } | null;
export type PortForwardingPendingAction =
  | { action: "create" }
  | { action: "edit"; id: string }
  | null;
export type KeychainPendingAction =
  | { action: "create-key" }
  | { action: "create-identity" }
  | { action: "edit-key"; id: string }
  | { action: "edit-identity"; id: string }
  | null;
const refusePending = (action: { action: string; id?: string } | null, type: TeamObjectType): boolean =>
  action !== null && refuseWhilePreviewing(targetOf(type)(action.id));

export type EnrollSource = "machine" | "link" | "paste";
export type EnrollTarget = { token: EnrollmentTokenParts; source: EnrollSource };
export type CloudAuthMode = "signin" | "register";
/** `link` moves the current local account to the cloud; `add` signs in to another one beside it; `reauth` renews the current one after the server ended its session. */
export type CloudAuthPurpose = "link" | "add" | "reauth";

export type MembersPanel = "invite" | "roles" | "security";

interface UIStore {
  sidebarOpen: boolean;
  homeView: boolean;
  activeNav: NavItem;
  lastPageNav: PageNavItem;
  omniOpen: boolean;
  omniSeed: string;
  /** Session the password picker types into, or null while it is closed. */
  passwordPickerFor: string | null;
  setPasswordPickerFor: (sessionId: string | null) => void;
  globalPanelOpen: Record<string, boolean>;
  setGlobalPanelOpen: (id: string, open: boolean) => void;
  toggleGlobalPanel: (id: string) => void;
  /** Width (px) reserved for a docked global panel; 0 = none docked. Generic — not tied to any single plugin. */
  dockedPanelWidth: number;
  setDockedPanelWidth: (width: number) => void;
  settingsOpen: boolean;
  /** The notification bell's popover. In the store so a deep link can open it. */
  notificationCenterOpen: boolean;
  /** Inbox entry a deep link asked for; the bell clears it once shown. */
  notificationFocusId: string | null;
  enrollTarget: EnrollTarget | null;
  cloudAuthOpen: boolean;
  cloudAuthMode: CloudAuthMode;
  cloudAuthPurpose: CloudAuthPurpose;
  settingsSection: SettingsSection;
  /** Mobile drill-down page: null = section list, otherwise the open section. */
  settingsSubPage: SettingsSection | null;
  settingsPluginPageId: string | null;
  settingsQuery: string;
  settingsChangedOnly: boolean;
  /** Browse-tab search / tag a caller asked for; the Plugins section consumes it. */
  pluginBrowseRequest: PluginBrowseRequest | null;
  /** Whether the Plugins nav group is expanded. Persisted; a selected child force-expands regardless. */
  pluginsNavExpanded: boolean;
  rightPanelOpen: boolean;
  rightPanelSection: RightPanelSection;
  rightPanelWidth: number;
  sideTabWidth: number;
  sideTabCollapsed: boolean;
  hostTreeOpen: boolean;
  hostTreeWidth: number;
  databaseLayout: DatabaseLayout;
  sftpPanelOpen: boolean;
  pendingSftpConnectionId: string | null;
  pendingSftpPair: PendingPair | null;
  uiScale: number;
  /**
   * Overrides the active theme's `terminalFontSize` when set. Null follows the
   * theme, which is the only place the size used to live — changing it meant
   * cloning a theme, or scaling the whole UI (#159).
   */
  terminalFontSize: number | null;
  homeLayoutMode: LayoutMode;
  homeSortMode: SortMode;
  /** The top level of the Hosts page also lists the hosts filed in folders. */
  homeAllFolders: boolean;
  keychainLayoutMode: LayoutMode;
  keychainSortMode: SortMode;
  homePendingAction: HomePendingAction;
  portForwardingLayoutMode: LayoutMode;
  activeTunnelsCollapsed: boolean;
  portForwardingSortMode: SortMode;
  membersLayoutMode: LayoutMode;
  membersSortMode: SortMode;
  snippetsLayoutMode: LayoutMode;
  snippetsSortMode: SortMode;
  knownHostsLayoutMode: LayoutMode;
  prefsUpdatedAt: string;
  portForwardingPendingAction: PortForwardingPendingAction;
  keychainPendingAction: KeychainPendingAction;
  importExportModal: ImportExportModalState;
  themeCreatorOpen: boolean;
  themeCreatorEditId: string | null;
  openImportExport: (mode: "import" | "export", opts?: ImportExportOpenOpts) => void;
  closeImportExport: () => void;
  openThemeImportExport: (mode: "import" | "export") => void;
  openThemeCreator: (editId?: string) => void;
  closeThemeCreator: () => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setHomeView: (v: boolean) => void;
  /** Leaves Home open if it is showing; `openPage` goes to the page itself. */
  setActiveNav: (nav: NavItem) => void;
  openPage: (nav: PageNavItem) => void;
  /** From the terminal view, go back to the page shown before it. */
  leaveTerminal: () => void;
  setOmniOpen: (open: boolean) => void;
  openOmniWith: (query: string) => void;
  setSettingsOpen: (open: boolean) => void;
  setNotificationCenterOpen: (open: boolean) => void;
  openNotificationCenter: (focusId?: string | null) => void;
  clearNotificationFocus: () => void;
  openCloudAuth: (mode?: CloudAuthMode, purpose?: CloudAuthPurpose) => void;
  closeCloudAuth: () => void;
  openEnroll: (token: EnrollmentTokenParts, source: EnrollSource) => void;
  closeEnroll: () => void;
  setCloudAuthMode: (mode: CloudAuthMode) => void;
  setSettingsSection: (section: SettingsSection) => void;
  setSettingsSubPage: (section: SettingsSection | null) => void;
  setSettingsPluginPageId: (id: string | null) => void;
  setPluginsNavExpanded: (expanded: boolean) => void;
  /** Select a plugin settings page as the current settings target (both shells). */
  selectPluginPage: (pageId: string) => void;
  openSettings: (section?: SettingsSection, pluginPageId?: string, opts?: { query?: string }) => void;
  setSettingsQuery: (query: string) => void;
  setSettingsChangedOnly: (on: boolean) => void;
  setPluginBrowseRequest: (request: PluginBrowseRequest | null) => void;
  setRightPanelOpen: (open: boolean) => void;
  setRightPanelSection: (section: RightPanelSection) => void;
  setRightPanelWidth: (width: number) => void;
  setSideTabWidth: (width: number) => void;
  setSideTabCollapsed: (collapsed: boolean) => void;
  toggleHostTree: () => void;
  setHostTreeWidth: (width: number) => void;
  setDatabaseLayout: (patch: Partial<DatabaseLayout>) => void;
  toggleRightPanel: (section?: RightPanelSection) => void;
  setSftpPanelOpen: (open: boolean) => void;
  openSftpWith: (connectionId: string) => void;
  openSftpPair: (pending: PendingPair) => void;
  clearPendingSftpConnection: () => void;
  clearPendingSftpPair: () => void;
  setUiScale: (value: number) => void;
  setTerminalFontSize: (value: number | null) => void;
  setHomeLayoutMode: (v: LayoutMode) => void;
  setHomeSortMode: (v: SortMode) => void;
  setHomeAllFolders: (value: boolean) => void;
  setKeychainLayoutMode: (v: LayoutMode) => void;
  setKeychainSortMode: (v: SortMode) => void;
  setHomePendingAction: (action: HomePendingAction) => void;
  setPortForwardingLayoutMode: (v: LayoutMode) => void;
  toggleActiveTunnelsCollapsed: () => void;
  setPortForwardingSortMode: (v: SortMode) => void;
  setPortForwardingPendingAction: (action: PortForwardingPendingAction) => void;
  setKeychainPendingAction: (action: KeychainPendingAction) => void;
  setMembersLayoutMode: (v: LayoutMode) => void;
  setMembersSortMode: (v: SortMode) => void;
  setSnippetsLayoutMode: (v: LayoutMode) => void;
  setSnippetsSortMode: (v: SortMode) => void;
  setKnownHostsLayoutMode: (v: LayoutMode) => void;
  snippetsPendingAction: SnippetsPendingAction;
  setSnippetsPendingAction: (action: SnippetsPendingAction) => void;
  membersPanelPending: MembersPanel | null;
  openMembersPanel: (panel: MembersPanel) => void;
  clearMembersPanelPending: () => void;
  openMembersNav: () => void;
  vaultSharePending: boolean;
  openVaultSharePending: () => void;
  clearVaultSharePending: () => void;
  whatsNewOpen: boolean;
  lastSeenChangelogVersion: string | null;
  openWhatsNew: () => void;
  closeWhatsNew: () => void;
  markChangelogSeen: (version: string) => void;
  imagePasteNoticeSeen: boolean;
  markImagePasteNoticeSeen: () => void;
  terminalKeysDrawerOpen: boolean;
  extraKeysEditorOpen: boolean;
  setExtraKeysEditorOpen: (open: boolean) => void;
  toggleTerminalKeysDrawer: () => void;
  terminalKeysDrawerTab: KeysDrawerTab;
  setTerminalKeysDrawerTab: (tab: KeysDrawerTab) => void;
  hostPanelPinned: boolean;
  setHostPanelPinned: (pinned: boolean) => void;
  /** Mobile SFTP shows two panes (else one). Device-local, like terminalKeysDrawerOpen.
   *  Wide screens default to two panes until the user picks a layout themselves. */
  mobileSftpTwoPanes: boolean;
  mobileSftpTwoPanesTouched: boolean;
  setMobileSftpTwoPanes: (value: boolean) => void;
  /** Mobile database results as cards or a table, for every session. Device-local. */
  mobileDbResultsLayout: DbResultsLayout;
  setMobileDbResultsLayout: (layout: DbResultsLayout) => void;
}

const createUiState: StateCreator<UIStore> = (set) => {
      /** A synced preference edit: stamp the section clock and push it. */
      const setPref = (patch: Partial<UIStore>) => {
        set({ ...patch, prefsUpdatedAt: settingsStamp() });
        pushSettingsChange();
      };
      return {
        sidebarOpen: true,
        homeView: true,
        activeNav: "hosts" as NavItem,
        lastPageNav: "hosts" as PageNavItem,
        omniOpen: false,
        omniSeed: "",
        passwordPickerFor: null as string | null,
        globalPanelOpen: {},
        dockedPanelWidth: 0,
        settingsOpen: false,
        notificationCenterOpen: false,
        notificationFocusId: null as string | null,
        enrollTarget: null as EnrollTarget | null,
        cloudAuthOpen: false,
        cloudAuthMode: "signin" as CloudAuthMode,
        cloudAuthPurpose: "link" as CloudAuthPurpose,
        settingsSection: "appearance" as SettingsSection,
        settingsQuery: "",
        settingsChangedOnly: false,
        settingsSubPage: null as SettingsSection | null,
        settingsPluginPageId: null as string | null,
        pluginBrowseRequest: null as PluginBrowseRequest | null,
        pluginsNavExpanded: true,
        rightPanelOpen: false,
        rightPanelSection: "themes" as RightPanelSection,
        rightPanelWidth: RIGHT_PANEL_WIDTH.default,
        sideTabWidth: SIDE_TAB_RAIL_WIDTH.default,
        sideTabCollapsed: false,
        hostTreeOpen: true,
        hostTreeWidth: HOST_TREE_WIDTH.default,
        databaseLayout: DATABASE_LAYOUT_DEFAULT,
        sftpPanelOpen: false,
        pendingSftpConnectionId: null as string | null,
        pendingSftpPair: null as PendingPair | null,
        uiScale: 1,
        terminalFontSize: null as number | null,
        homeLayoutMode: "grid" as LayoutMode,
        homeSortMode: "newest" as SortMode,
        homeAllFolders: false,
        keychainLayoutMode: "list" as LayoutMode,
        keychainSortMode: "newest" as SortMode,
        homePendingAction: null as HomePendingAction,
        portForwardingLayoutMode: "list" as LayoutMode,
        activeTunnelsCollapsed: false,
        portForwardingSortMode: "newest" as SortMode,
        portForwardingPendingAction: null as PortForwardingPendingAction,
        membersLayoutMode: "list" as LayoutMode,
        membersSortMode: "role-asc" as SortMode,
        snippetsLayoutMode: "list" as LayoutMode,
        snippetsSortMode: "name-asc" as SortMode,
        knownHostsLayoutMode: "grid" as LayoutMode,
        snippetsPendingAction: null as SnippetsPendingAction,
        membersPanelPending: null,
        vaultSharePending: false,
        whatsNewOpen: false,
        lastSeenChangelogVersion: null as string | null,
        imagePasteNoticeSeen: false,
        terminalKeysDrawerOpen: false,
        extraKeysEditorOpen: false,
        terminalKeysDrawerTab: "nav" as KeysDrawerTab,
        hostPanelPinned: false,
        mobileSftpTwoPanes: false,
        mobileSftpTwoPanesTouched: false,
        mobileDbResultsLayout: "cards" as DbResultsLayout,
        prefsUpdatedAt: new Date(0).toISOString(),
        keychainPendingAction: null as KeychainPendingAction,
        importExportModal: { open: false, mode: "export" as const, section: "vaults" as ImportExportSection },
        themeCreatorOpen: false,
        themeCreatorEditId: null as string | null,
        openImportExport: (mode, opts) => set({ importExportModal: { open: true, mode, section: opts?.section ?? "vaults", preselectedTypes: opts?.preselectedTypes, single: opts?.single, bulk: opts?.bulk, source: opts?.source, autoTrigger: opts?.autoTrigger, nonce: ieNonce++ } }),
        closeImportExport: () => set((s) => ({ importExportModal: { ...s.importExportModal, open: false } })),
        openThemeImportExport: (mode) => set({ importExportModal: { open: true, mode, section: "user-data" as ImportExportSection, nonce: ieNonce++ } }),
        openThemeCreator: (editId) => set({ themeCreatorOpen: true, themeCreatorEditId: editId ?? null, settingsOpen: false }),
        closeThemeCreator: () => set({ themeCreatorOpen: false, themeCreatorEditId: null }),
        toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
        setSidebarOpen: (open) => set({ sidebarOpen: open }),
        setHomeView: (v) => set({ homeView: v }),
        setActiveNav: (nav) => set(navTo(nav)),
        openPage: (nav) => set(pageTo(nav)),
        leaveTerminal: () => set((s) => (s.activeNav === "terminal" ? { activeNav: s.lastPageNav } : {})),
        setOmniOpen: (open) => set({ omniOpen: open, ...(open ? {} : { omniSeed: "" }) }),
        setPasswordPickerFor: (sessionId) => set({ passwordPickerFor: sessionId }),
        openOmniWith: (query) => set({ omniOpen: true, omniSeed: query }),
        setGlobalPanelOpen: (id, open) => set((s) => ({ globalPanelOpen: { ...s.globalPanelOpen, [id]: open } })),
        toggleGlobalPanel: (id) => set((s) => ({ globalPanelOpen: { ...s.globalPanelOpen, [id]: !s.globalPanelOpen[id] } })),
        setDockedPanelWidth: (width) => set({ dockedPanelWidth: width }),
        setSettingsOpen: (open) => set((s) => ({ settingsOpen: open, settingsSubPage: open ? s.settingsSubPage : null, ...(open ? {} : NO_SETTINGS_FILTER) })),
        setNotificationCenterOpen: (open) => set((s) => ({ notificationCenterOpen: open, notificationFocusId: open ? s.notificationFocusId : null })),
        openNotificationCenter: (focusId) => set({ notificationCenterOpen: true, notificationFocusId: focusId ?? null }),
        clearNotificationFocus: () => set({ notificationFocusId: null }),
        openCloudAuth: (mode, purpose) => set({ cloudAuthOpen: true, cloudAuthMode: mode ?? "signin", cloudAuthPurpose: purpose ?? "link" }),
        closeCloudAuth: () => set({ cloudAuthOpen: false }),
        openEnroll: (token, source) => set({ enrollTarget: { token, source }, notificationCenterOpen: false, notificationFocusId: null }),
        closeEnroll: () => set({ enrollTarget: null }),
        setCloudAuthMode: (mode) => set({ cloudAuthMode: mode }),
        // Selecting a builtin section must drop any plugin target, or
        // `settingsPluginPageId ?? settingsSection` would keep showing the plugin pane.
        setSettingsSection: (section) => set({ settingsSection: section, settingsPluginPageId: null, ...NO_SETTINGS_FILTER }),
        setSettingsSubPage: (section) => set({ settingsSubPage: section, settingsPluginPageId: null, ...NO_SETTINGS_FILTER }),
        setSettingsQuery: (query) => set({ settingsQuery: query }),
        setSettingsChangedOnly: (on) => set({ settingsChangedOnly: on }),
        setSettingsPluginPageId: (id) => set({ settingsPluginPageId: id }),
        setPluginsNavExpanded: (expanded) => set({ pluginsNavExpanded: expanded }),
        selectPluginPage: (pageId) =>
          set({ settingsSection: "plugins", settingsSubPage: "plugins", settingsPluginPageId: pageId, ...NO_SETTINGS_FILTER }),
        // section given = deep-link → mobile drills straight in; no section = plain open → mobile lands on the list.
        openSettings: (section, pluginPageId, opts) => set((s) => ({ settingsOpen: true, settingsSection: section ?? s.settingsSection, settingsSubPage: section ?? null, settingsPluginPageId: pluginPageId ?? null, settingsQuery: opts?.query ?? "", settingsChangedOnly: false })),
        setPluginBrowseRequest: (request) => set({ pluginBrowseRequest: request }),
        setRightPanelOpen: (open) => set({ rightPanelOpen: open }),
        setRightPanelSection: (section) => set({ rightPanelSection: section }),
        setRightPanelWidth: (width) => set({ rightPanelWidth: clampRightPanelWidth(width) }),
        setSideTabWidth: (width) => set({ sideTabWidth: clampSideTabWidth(width) }),
        setSideTabCollapsed: (collapsed) => set({ sideTabCollapsed: collapsed }),
        toggleHostTree: () => set((s) => ({ hostTreeOpen: !s.hostTreeOpen })),
        setHostTreeWidth: (width) => set({ hostTreeWidth: clampWidth(width, HOST_TREE_WIDTH) }),
        setDatabaseLayout: (patch) => set((s) => ({ databaseLayout: { ...s.databaseLayout, ...patch } })),
        toggleRightPanel: (section) =>
          set((s) => ({
            rightPanelOpen: section && section !== s.rightPanelSection ? true : !s.rightPanelOpen,
            rightPanelSection: section ?? s.rightPanelSection,
          })),
        setSftpPanelOpen: (open) => set({ sftpPanelOpen: open }),
        openSftpWith: (connectionId) => refuseWhilePreviewing(connectionTarget(connectionId)) || set({ sftpPanelOpen: true, pendingSftpConnectionId: connectionId }),
        clearPendingSftpConnection: () => set({ pendingSftpConnectionId: null }),
        openSftpPair: (pending) => refuseWhilePreviewing(connectionTarget(pendingConnectionId(pending))) || set({ sftpPanelOpen: true, pendingSftpPair: pending }),
        clearPendingSftpPair: () => set({ pendingSftpPair: null }),
        setUiScale: (value) => setPref({ uiScale: clampUiScale(value) }),
        setTerminalFontSize: (value) => setPref({ terminalFontSize: value === null ? null : clampTerminalFontSize(value) }),
        setHomeLayoutMode: (v) => setPref({ homeLayoutMode: v }),
        setHomeSortMode: (v) => setPref({ homeSortMode: v }),
        setHomeAllFolders: (v) => setPref({ homeAllFolders: v }),
        setKeychainLayoutMode: (v) => setPref({ keychainLayoutMode: v }),
        setKeychainSortMode: (v) => setPref({ keychainSortMode: v }),
        setHomePendingAction: (action) => refusePending(action, "connection") || set({ homePendingAction: action }),
        setPortForwardingLayoutMode: (v) => setPref({ portForwardingLayoutMode: v }),
        toggleActiveTunnelsCollapsed: () => set((s) => ({ activeTunnelsCollapsed: !s.activeTunnelsCollapsed })),
        setPortForwardingSortMode: (v) => setPref({ portForwardingSortMode: v }),
        setPortForwardingPendingAction: (action) => refusePending(action, "port_forwarding_rule") || set({ portForwardingPendingAction: action }),
        setKeychainPendingAction: (action) =>
          refusePending(action, action?.action === "edit-identity" ? "identity" : "key") || set({ keychainPendingAction: action }),
        setMembersLayoutMode: (v) => setPref({ membersLayoutMode: v }),
        setMembersSortMode: (v) => setPref({ membersSortMode: v }),
        setSnippetsLayoutMode: (v) => setPref({ snippetsLayoutMode: v }),
        setSnippetsSortMode: (v) => setPref({ snippetsSortMode: v }),
        setKnownHostsLayoutMode: (v) => setPref({ knownHostsLayoutMode: v }),
        setSnippetsPendingAction: (action) => refusePending(action, "snippet") || set({ snippetsPendingAction: action }),
        openMembersPanel: (panel) => set({ ...pageTo("members"), membersPanelPending: panel }),
        clearMembersPanelPending: () => set({ membersPanelPending: null }),
        openMembersNav: () => set(pageTo("members")),
        openVaultSharePending: () => set({ vaultSharePending: true }),
        clearVaultSharePending: () => set({ vaultSharePending: false }),
        openWhatsNew: () => set({ whatsNewOpen: true }),
        closeWhatsNew: () => set({ whatsNewOpen: false }),
        markChangelogSeen: (version) => set({ lastSeenChangelogVersion: version }),
        markImagePasteNoticeSeen: () => set({ imagePasteNoticeSeen: true }),
        toggleTerminalKeysDrawer: () => set((s) => ({ terminalKeysDrawerOpen: !s.terminalKeysDrawerOpen })),
        setExtraKeysEditorOpen: (open) => set({ extraKeysEditorOpen: open }),
        setTerminalKeysDrawerTab: (tab) => set({ terminalKeysDrawerTab: tab }),
        setHostPanelPinned: (pinned) => set({ hostPanelPinned: pinned }),
        setMobileSftpTwoPanes: (value) => set({ mobileSftpTwoPanes: value, mobileSftpTwoPanesTouched: true }),
        setMobileDbResultsLayout: (layout) => set({ mobileDbResultsLayout: layout }),
      };
};

// Panel geometry and navigation belong to each workspace. These preferences belong to the user.
function sharedPreferences(state: UIStore) {
  return {
    uiScale: state.uiScale,
    terminalFontSize: state.terminalFontSize,
    settingsSection: state.settingsSection,
    pluginsNavExpanded: state.pluginsNavExpanded,
    homeLayoutMode: state.homeLayoutMode,
    homeSortMode: state.homeSortMode,
    homeAllFolders: state.homeAllFolders,
    keychainLayoutMode: state.keychainLayoutMode,
    keychainSortMode: state.keychainSortMode,
    portForwardingLayoutMode: state.portForwardingLayoutMode,
    activeTunnelsCollapsed: state.activeTunnelsCollapsed,
    portForwardingSortMode: state.portForwardingSortMode,
    membersLayoutMode: state.membersLayoutMode,
    membersSortMode: state.membersSortMode,
    snippetsLayoutMode: state.snippetsLayoutMode,
    snippetsSortMode: state.snippetsSortMode,
    knownHostsLayoutMode: state.knownHostsLayoutMode,
    databaseLayout: state.databaseLayout,
    prefsUpdatedAt: state.prefsUpdatedAt,
    lastSeenChangelogVersion: state.lastSeenChangelogVersion,
    imagePasteNoticeSeen: state.imagePasteNoticeSeen,
    terminalKeysDrawerOpen: state.terminalKeysDrawerOpen,
    terminalKeysDrawerTab: state.terminalKeysDrawerTab,
    mobileSftpTwoPanes: state.mobileSftpTwoPanes,
    mobileSftpTwoPanesTouched: state.mobileSftpTwoPanesTouched,
    mobileDbResultsLayout: state.mobileDbResultsLayout,
  };
}

export const mainUIStore = create<UIStore>()(
  persist(createUiState, {
      name: "voltius-ui",
      version: 1,
      // v0 → v1: plugin right-panel section ids became "${pluginId}:${sectionId}"
      // (namespaced). A persisted "plugin:<oldId>" selection from before that
      // change no longer matches any registered section — drop it back to the
      // default rather than leaving the panel blank after upgrade.
      migrate: (persisted, version) => {
        const state = persisted as { rightPanelSection?: string } | undefined;
        if (version < 1 && typeof state?.rightPanelSection === "string" && state.rightPanelSection.startsWith("plugin:")) {
          state.rightPanelSection = "themes";
        }
        return state as unknown as UIStore;
      },
      partialize: (state) => ({
        ...sharedPreferences(state),
        rightPanelOpen: state.rightPanelOpen,
        rightPanelSection: state.rightPanelSection,
        rightPanelWidth: state.rightPanelWidth,
        sideTabWidth: state.sideTabWidth,
        sideTabCollapsed: state.sideTabCollapsed,
        hostTreeOpen: state.hostTreeOpen,
        hostTreeWidth: state.hostTreeWidth,
        hostPanelPinned: state.hostPanelPinned,
      }),
    },
  ),
);

export const useUIStore = scopedStore<UIStore, typeof mainUIStore>(mainUIStore, (scope) => {
  const local = createStore(createUiState);
  const sync = (target: typeof local, source: UIStore) => {
    const prefs = sharedPreferences(source);
    const current = target.getState();
    if ((Object.keys(prefs) as (keyof typeof prefs)[]).some((key) => prefs[key] !== current[key])) {
      target.setState(prefs);
    }
  };
  sync(local, mainUIStore.getState());
  scope.cleanup.add(mainUIStore.subscribe((s) => sync(local, s)));
  scope.cleanup.add(local.subscribe((s) => sync(mainUIStore, s)));
  return local;
});

export function editHostOnPage(id: string, ui = useUIStore.getState()): void {
  ui.setHomePendingAction({ action: "edit", id });
  ui.openPage("hosts");
}

/** Bring the terminal view forward in the window where a launch was requested. */
export function goToTerminal(ui = useUIStore.getState()): void {
  ui.setSidebarOpen(false);
  ui.setSftpPanelOpen(false);
  ui.setActiveNav("terminal");
}
