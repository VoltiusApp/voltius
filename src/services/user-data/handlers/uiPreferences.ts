import i18n from "@/i18n";
import { useUIStore } from "@/stores/uiStore";
import type { LayoutMode, SortMode } from "@/stores/uiStore";
import { pushSettingsChange, settingsStamp } from "@/stores/remoteApplyGuard";
import { lastWriteWins, type UserDataHandler } from "../handler";

// `terminalFontSize` is deliberately absent: it is device-scoped. A readable
// size on a phone is not a readable size on a desktop, and syncing it would
// undo the per-device choice the setting exists to give (#159). It persists
// locally through uiStore's own localStorage middleware.
interface UIPrefsData {
  uiScale: number;
  homeLayoutMode: LayoutMode;
  homeSortMode: SortMode;
  homeAllFolders: boolean;
  keychainLayoutMode: LayoutMode;
  keychainSortMode: SortMode;
  portForwardingLayoutMode: LayoutMode;
  portForwardingSortMode: SortMode;
  snippetsSortMode: SortMode;
}

export const uiPreferencesHandler: UserDataHandler = {
  key: "uiPreferences",
  icon: "lucide:layout-dashboard",

  export(): UIPrefsData {
    const s = useUIStore.getState();
    return {
      uiScale: s.uiScale,
      homeLayoutMode: s.homeLayoutMode,
      homeSortMode: s.homeSortMode,
      homeAllFolders: s.homeAllFolders,
      keychainLayoutMode: s.keychainLayoutMode,
      keychainSortMode: s.keychainSortMode,
      portForwardingLayoutMode: s.portForwardingLayoutMode,
      portForwardingSortMode: s.portForwardingSortMode,
      snippetsSortMode: s.snippetsSortMode,
    };
  },

  async import(data: unknown): Promise<void> {
    const d = data as Partial<UIPrefsData>;
    const s = useUIStore.getState();
    if (d.uiScale != null) s.setUiScale(d.uiScale);
    if (d.homeLayoutMode) s.setHomeLayoutMode(d.homeLayoutMode);
    if (d.homeSortMode) s.setHomeSortMode(d.homeSortMode);
    if (d.homeAllFolders != null) s.setHomeAllFolders(d.homeAllFolders);
    if (d.keychainLayoutMode) s.setKeychainLayoutMode(d.keychainLayoutMode);
    if (d.keychainSortMode) s.setKeychainSortMode(d.keychainSortMode);
    if (d.portForwardingLayoutMode) s.setPortForwardingLayoutMode(d.portForwardingLayoutMode);
    if (d.portForwardingSortMode) s.setPortForwardingSortMode(d.portForwardingSortMode);
    if (d.snippetsSortMode) s.setSnippetsSortMode(d.snippetsSortMode);
  },

  merge: lastWriteWins,

  getTimestamp(): string {
    return useUIStore.getState().prefsUpdatedAt;
  },

  touch(): void {
    useUIStore.setState({ prefsUpdatedAt: settingsStamp() });
    pushSettingsChange();
  },

  describe(): string {
    const s = useUIStore.getState();
    return i18n.t("importExport.userData.describe.uiPreferences", { scale: s.uiScale, layout: s.homeLayoutMode });
  },
};
