import i18n from "@/i18n";
import { useShortcutStore } from "@/stores/shortcutStore";
import { pushSettingsChange, settingsStamp } from "@/stores/remoteApplyGuard";
import { lastWriteWins, type UserDataHandler } from "../handler";

interface ShortcutOverride {
  id: string;
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

export const shortcutsHandler: UserDataHandler = {
  key: "shortcuts",
  icon: "lucide:keyboard",

  export(): ShortcutOverride[] {
    const { shortcuts, pluginBindings } = useShortcutStore.getState();
    return [
      ...shortcuts.map(({ id, key, ctrl, shift, alt }) => ({ id, key, ctrl, shift, alt: alt ?? false })),
      ...Object.entries(pluginBindings).map(([id, alias]) => ({
        id, key: alias.key, ctrl: alias.ctrl, shift: alias.shift, alt: alias.alt ?? false,
      })),
    ];
  },

  async import(data: unknown): Promise<void> {
    const overrides = data as ShortcutOverride[];
    const store = useShortcutStore.getState();
    for (const o of (overrides ?? [])) {
      store.setKey(o.id, o.key, o.ctrl, o.shift, o.alt ?? false);
    }
  },

  merge: lastWriteWins,

  getTimestamp(): string {
    return useShortcutStore.getState().shortcutsUpdatedAt;
  },

  touch(): void {
    useShortcutStore.setState({ shortcutsUpdatedAt: settingsStamp() });
    pushSettingsChange();
  },

  describe(): string {
    const { shortcuts, pluginBindings } = useShortcutStore.getState();
    const overrides = shortcuts.filter(
      (sc) => sc.key !== sc.defaultKey,
    ).length + Object.keys(pluginBindings).length;
    return overrides > 0
      ? i18n.t("importExport.userData.describe.shortcutsOverrides", { count: overrides })
      : i18n.t("importExport.userData.describe.shortcutsDefaults");
  },
};
