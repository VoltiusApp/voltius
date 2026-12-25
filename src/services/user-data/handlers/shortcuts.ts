import i18n from "@/i18n";
import { chordOfDefault, getDefaultShortcut, isTabShortcutId, sameChord, UNBOUND_ALIAS, useShortcutStore, type ShortcutAlias } from "@/stores/shortcutStore";
import { pushSettingsChange, settingsStamp } from "@/stores/remoteApplyGuard";
import { MAC_WEBVIEW } from "@/utils/macWebview";
import { lastWriteWins, type UserDataHandler } from "../handler";

type TabDefaults = "mac" | "other";

const TAB_DEFAULTS: TabDefaults = MAC_WEBVIEW ? "mac" : "other";

interface ShortcutOverride {
  id: string;
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** Second chord for Tab 1..20 positions. */
  secondary?: ShortcutAlias;
  /** Set while a tab position holds its default, which differs between macOS and the rest. */
  defaultOn?: TabDefaults;
  /** A plugin shortcut put back to its default. */
  reset?: true;
}

const atTabDefault = (id: string, alias: ShortcutAlias) =>
  isTabShortcutId(id) && sameChord(alias, chordOfDefault(getDefaultShortcut(id)!));

export const shortcutsHandler: UserDataHandler = {
  key: "shortcuts",
  icon: "lucide:keyboard",

  export(): ShortcutOverride[] {
    const { shortcuts, pluginBindings } = useShortcutStore.getState();
    return [
      ...shortcuts.map(({ id, key, ctrl, shift, alt, secondary }): ShortcutOverride => ({
        id, key, ctrl, shift, alt: alt ?? false, secondary: { ...(secondary ?? UNBOUND_ALIAS) },
        ...(atTabDefault(id, { key, ctrl, shift, alt }) && { defaultOn: TAB_DEFAULTS }),
      })),
      ...Object.entries(pluginBindings).map(([id, alias]): ShortcutOverride =>
        alias ? { id, ...alias } : { id, ...UNBOUND_ALIAS, reset: true }),
    ];
  },

  async import(data: unknown): Promise<void> {
    const overrides = data as ShortcutOverride[];
    const store = useShortcutStore.getState();
    const clearTabConflicts = (id: string, aliases: ShortcutAlias[]) => {
      if (isTabShortcutId(id)) return;
      for (const sc of useShortcutStore.getState().shortcuts) {
        if (!isTabShortcutId(sc.id)) continue;
        if (aliases.some((alias) => alias.key && sameChord(sc, alias))) store.setKey(sc.id, "", false, false, false);
        if (aliases.some((alias) => alias.key && sameChord(sc.secondary, alias))) store.setKey(sc.id, "", false, false, false, 2);
      }
    };
    for (const o of (overrides ?? [])) {
      if (o.reset) {
        store.reset(o.id);
        continue;
      }
      const primary: ShortcutAlias = { key: o.key, ctrl: o.ctrl, shift: o.shift, alt: o.alt ?? false };
      const aliases = o.secondary ? [primary, o.secondary] : [primary];
      // An older client does not know the tab defaults; its explicit binding
      // must win over a tab chord instead of being shadowed by one.
      clearTabConflicts(o.id, aliases);
      // Another platform's default is no choice of the user's.
      if (!o.defaultOn || o.defaultOn === TAB_DEFAULTS) store.setKey(o.id, primary.key, primary.ctrl, primary.shift, primary.alt);
      if (o.secondary) store.setKey(o.id, o.secondary.key, o.secondary.ctrl, o.secondary.shift, o.secondary.alt ?? false, 2);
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
      (sc) => sc.key !== sc.defaultKey || !sameChord(sc.secondary ?? UNBOUND_ALIAS, UNBOUND_ALIAS),
    ).length + Object.values(pluginBindings).filter(Boolean).length;
    return overrides > 0
      ? i18n.t("importExport.userData.describe.shortcutsOverrides", { count: overrides })
      : i18n.t("importExport.userData.describe.shortcutsDefaults");
  },
};
