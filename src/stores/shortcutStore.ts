import { create } from "zustand";
import { persist } from "zustand/middleware";
import { pushSettingsChange, settingsStamp } from "./remoteApplyGuard";
import { chordKey, primaryModifier, primaryModifierLabel, secondaryModifier, sharesCtrlWithShell } from "@/utils/primaryModifier";
import { isMobileShell } from "@/utils/platform";
import { MAC_WEBVIEW } from "@/utils/macWebview";

export interface ShortcutAlias {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

export const UNBOUND_ALIAS: ShortcutAlias = { key: "", ctrl: false, shift: false, alt: false };

export interface Shortcut {
  id: string;
  /** i18n key resolving to the display label, translated at render time (see ShortcutsSection.tsx) */
  labelKey: string;
  /** i18n key resolving to the display description, translated at render time */
  descriptionKey: string;
  defaultKey: string;
  key: string; // current (possibly overridden) key
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** Second chord (Tab 1..20 positions only); unbound unless the user sets it. */
  secondary: ShortcutAlias;
}

export type ShortcutSlot = 1 | 2;

export type ShortcutDefault = Omit<Shortcut, "key" | "secondary">;

export const TAB_SHORTCUT_COUNT = 20;

export function tabShortcutId(index: number): string {
  return `tab-${index}`;
}

const TAB_SHORTCUT_RE = /^tab-(1[0-9]|20|[1-9])$/;

export function tabShortcutNumber(id: string): number | null {
  const match = TAB_SHORTCUT_RE.exec(id);
  return match ? Number(match[1]) : null;
}

export function isTabShortcutId(id: string): boolean {
  return tabShortcutNumber(id) !== null;
}

/** Newer defaults that give way when the user already bound their chord to something else. */
export const yieldsToUserChord = (id: string) => isTabShortcutId(id) || id === "insert-password";

/** i18n interpolation parameters for a shortcut id; only tab positions carry one. */
export function shortcutParams(id: string): { n: number } | undefined {
  const n = tabShortcutNumber(id);
  return n === null ? undefined : { n };
}

/** Static alias definitions — not persisted, always active */
const ALIASES: Record<string, ShortcutAlias[]> = {
  omni: [
    { key: "P",  ctrl: true,  shift: true,  alt: false },
    { key: "F1", ctrl: false, shift: false, alt: false },
  ],
  redo: [
    { key: "y", ctrl: true, shift: false, alt: false },
  ],
};

export function getAliases(id: string): ShortcutAlias[] | undefined {
  return ALIASES[id];
}

export function getDefaultShortcut(id: string): ShortcutDefault | undefined {
  return DEFAULTS.find((d) => d.id === id);
}

const DEFAULTS: ShortcutDefault[] = [
  { id: "omni",            labelKey: "settings.shortcuts.items.omni.label",            descriptionKey: "settings.shortcuts.items.omni.desc",            defaultKey: "k",      ctrl: true,  shift: false, alt: false },
  { id: "shortcuts",       labelKey: "settings.shortcuts.items.shortcuts.label",       descriptionKey: "settings.shortcuts.items.shortcuts.desc",       defaultKey: " ",      ctrl: true,  shift: false, alt: false },
  { id: "themes",          labelKey: "settings.shortcuts.items.themes.label",          descriptionKey: "settings.shortcuts.items.themes.desc",          defaultKey: ",",      ctrl: true,  shift: false, alt: false },
  { id: "new-tab",         labelKey: "settings.shortcuts.items.newTab.label",          descriptionKey: "settings.shortcuts.items.newTab.desc",          defaultKey: "t",      ctrl: true,  shift: false, alt: false },
  { id: "new-window",      labelKey: "settings.shortcuts.items.newWindow.label",       descriptionKey: "settings.shortcuts.items.newWindow.desc",       defaultKey: "n",      ctrl: true,  shift: true,  alt: false },
  { id: "open-local-terminal", labelKey: "settings.shortcuts.items.openLocalTerminal.label", descriptionKey: "settings.shortcuts.items.openLocalTerminal.desc", defaultKey: "l", ctrl: true, shift: true, alt: false },
  { id: "duplicate-session",       labelKey: "settings.shortcuts.items.duplicateSession.label",      descriptionKey: "settings.shortcuts.items.duplicateSession.desc",      defaultKey: "d", ctrl: true, shift: true,  alt: false },
  { id: "duplicate-session-split", labelKey: "settings.shortcuts.items.duplicateSessionSplit.label", descriptionKey: "settings.shortcuts.items.duplicateSessionSplit.desc", defaultKey: "d", ctrl: true, shift: false, alt: true },
  { id: "close-tab",       labelKey: "settings.shortcuts.items.closeTab.label",        descriptionKey: "settings.shortcuts.items.closeTab.desc",        defaultKey: "w",      ctrl: true,  shift: false, alt: false },
  { id: "next-tab",        labelKey: "settings.shortcuts.items.nextTab.label",         descriptionKey: "settings.shortcuts.items.nextTab.desc",         defaultKey: "Tab",    ctrl: true,  shift: false, alt: false },
  { id: "prev-tab",        labelKey: "settings.shortcuts.items.prevTab.label",         descriptionKey: "settings.shortcuts.items.prevTab.desc",         defaultKey: "Tab",    ctrl: true,  shift: true,  alt: false },
  ...Array.from({ length: TAB_SHORTCUT_COUNT }, (_, i): ShortcutDefault => {
    const n = i + 1;
    // Ctrl+digit belongs to the shell; ⌘+digit does not.
    const defaultKey = MAC_WEBVIEW && n <= 10 ? String(n % 10) : "";
    const bound = defaultKey !== "";
    return {
      id: tabShortcutId(n),
      labelKey: "settings.shortcuts.items.tab.label",
      descriptionKey: "settings.shortcuts.items.tab.desc",
      defaultKey,
      ctrl: bound,
      shift: false,
      alt: false,
    };
  }),
  { id: "sidebar",         labelKey: "settings.shortcuts.items.sidebar.label",         descriptionKey: "settings.shortcuts.items.sidebar.desc",         defaultKey: "b",      ctrl: true,  shift: false, alt: false },
  { id: "delete",          labelKey: "settings.shortcuts.items.delete.label",          descriptionKey: "settings.shortcuts.items.delete.desc",          defaultKey: "Delete", ctrl: false, shift: false, alt: false },
  { id: "rename",          labelKey: "settings.shortcuts.items.rename.label",          descriptionKey: "settings.shortcuts.items.rename.desc",          defaultKey: "F2",     ctrl: false, shift: false, alt: false },
  { id: "undo",            labelKey: "settings.shortcuts.items.undo.label",            descriptionKey: "settings.shortcuts.items.undo.desc",            defaultKey: "z",      ctrl: true,  shift: false, alt: false },
  { id: "redo",            labelKey: "settings.shortcuts.items.redo.label",            descriptionKey: "settings.shortcuts.items.redo.desc",            defaultKey: "z",      ctrl: true,  shift: true,  alt: false },
  { id: "filter",          labelKey: "settings.shortcuts.items.filter.label",          descriptionKey: "settings.shortcuts.items.filter.desc",          defaultKey: "f",      ctrl: true,  shift: false, alt: false },
  { id: "terminal-search", labelKey: "settings.shortcuts.items.terminalSearch.label",  descriptionKey: "settings.shortcuts.items.terminalSearch.desc",  defaultKey: "f",      ctrl: true,  shift: false, alt: false },
  { id: "terminal-clear",      labelKey: "settings.shortcuts.items.terminalClear.label",     descriptionKey: "settings.shortcuts.items.terminalClear.desc",     defaultKey: "k", ctrl: true, shift: true, alt: false },
  { id: "terminal-select-all", labelKey: "settings.shortcuts.items.terminalSelectAll.label", descriptionKey: "settings.shortcuts.items.terminalSelectAll.desc", defaultKey: "a", ctrl: true, shift: true, alt: false },
  { id: "insert-password", labelKey: "settings.shortcuts.items.insertPassword.label",  descriptionKey: "settings.shortcuts.items.insertPassword.desc",  defaultKey: "y",      ctrl: true,  shift: true,  alt: false },
  { id: "history",         labelKey: "settings.shortcuts.items.history.label",         descriptionKey: "settings.shortcuts.items.history.desc",         defaultKey: "h",      ctrl: true,  shift: true,  alt: false },
  { id: "snippets",        labelKey: "settings.shortcuts.items.snippets.label",        descriptionKey: "settings.shortcuts.items.snippets.desc",        defaultKey: "s",      ctrl: true,  shift: true,  alt: false },
  { id: "panel-themes",    labelKey: "settings.shortcuts.items.panelThemes.label",     descriptionKey: "settings.shortcuts.items.panelThemes.desc",     defaultKey: "t",      ctrl: true,  shift: true,  alt: false },
  { id: "panel-notes",     labelKey: "settings.shortcuts.items.panelNotes.label",      descriptionKey: "settings.shortcuts.items.panelNotes.desc",      defaultKey: "m",      ctrl: true,  shift: true,  alt: false },
  { id: "copy",  labelKey: "settings.shortcuts.items.copy.label",  descriptionKey: "settings.shortcuts.items.copy.desc",  defaultKey: "c", ctrl: true, shift: false, alt: false },
  { id: "cut",   labelKey: "settings.shortcuts.items.cut.label",   descriptionKey: "settings.shortcuts.items.cut.desc",   defaultKey: "x", ctrl: true, shift: false, alt: false },
  { id: "paste", labelKey: "settings.shortcuts.items.paste.label", descriptionKey: "settings.shortcuts.items.paste.desc", defaultKey: "v", ctrl: true, shift: false, alt: false },
];

/** A shortcut contributed by a plugin through api.shortcuts.register. */
export interface PluginShortcut {
  /** `${pluginId}:${id}` — namespaced by the plugin runtime. */
  id: string;
  pluginId: string;
  label: () => string;
  description: () => string;
  pluginName: string;
  /** Used until the user binds a chord in Settings → Shortcuts. */
  defaultAlias: ShortcutAlias;
  execute: () => void;
}

export function sameChord(a: ShortcutAlias, b: ShortcutAlias): boolean {
  return normalizeShortcutKey(a.key) === normalizeShortcutKey(b.key)
    && a.ctrl === b.ctrl && a.shift === b.shift && (a.alt ?? false) === (b.alt ?? false);
}

/** Plugin shortcuts fire even while typing, so a chord that types text or edits it is refused. */
export function isPluginChordAllowed(alias: ShortcutAlias): boolean {
  return alias.ctrl || alias.alt || /^F\d{1,2}$/.test(alias.key);
}

const MODIFIER_TOKENS = new Set(["ctrl", "shift", "alt"]);
const NAMED_KEYS = new Map<string, string>([
  ["space", " "],
  ...["Enter", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
    .map((key) => [key.toLowerCase(), key] as const),
]);

function parseKeyToken(token: string): string {
  if (token.length === 1) return token;
  if (/^f([1-9]|1\d|2[0-4])$/.test(token)) return token.toUpperCase();
  return NAMED_KEYS.get(token) ?? "";
}

/** Parse a PluginShortcut.defaultKey string ("ctrl+shift+f") into an alias; unbound when it is unusable. */
export function parseShortcutAlias(raw: string | undefined): ShortcutAlias {
  if (!raw) return { ...UNBOUND_ALIAS };
  const parts = raw.split("+").map((p) => p.trim().toLowerCase());
  const alias: ShortcutAlias = {
    key: parseKeyToken(parts.pop() ?? ""),
    ctrl: parts.includes("ctrl"),
    shift: parts.includes("shift"),
    alt: parts.includes("alt"),
  };
  if (!alias.key || parts.some((p) => !MODIFIER_TOKENS.has(p)) || !isPluginChordAllowed(alias)) {
    console.warn(`[shortcuts] Ignoring unsupported default shortcut "${raw}"`);
    return { ...UNBOUND_ALIAS };
  }
  return alias;
}

type ShortcutBindings = Pick<ShortcutStore, "shortcuts" | "pluginShortcuts" | "pluginBindings">;

/** The plugin's default chord, or unbound while something else holds it. */
export function pluginDefaultAlias(state: ShortcutBindings, def: PluginShortcut): ShortcutAlias {
  const holds = (alias: ShortcutAlias) => sameChord(alias, def.defaultAlias);
  const index = state.pluginShortcuts.findIndex((p) => p.id === def.id);
  const taken = state.shortcuts.some((sc) => holds(sc) || holds(sc.secondary) || ALIASES[sc.id]?.some(holds))
    || state.pluginShortcuts.some((p, i) => {
      if (p.id === def.id) return false;
      const binding = state.pluginBindings[p.id];
      return binding ? holds(binding) : i < index && holds(p.defaultAlias);
    });
  return taken ? UNBOUND_ALIAS : def.defaultAlias;
}

/** The chord currently in effect for a plugin shortcut (user binding wins over the default). */
export function pluginShortcutAlias(state: ShortcutBindings, def: PluginShortcut): ShortcutAlias {
  return state.pluginBindings[def.id] ?? pluginDefaultAlias(state, def);
}

const atDefaultChord = (sc: Shortcut) => sameChord(sc, chordOfDefault(getDefaultShortcut(sc.id)!));

const omniOf = (shortcuts: Shortcut[]) => shortcuts.find((sc) => sc.id === "omni")!;

/** The chord that opens Omni Search in a focused terminal while its default Ctrl+K goes to the shell. */
export function omniTerminalAlias(shortcuts: Shortcut[]): ShortcutAlias | undefined {
  const omni = omniOf(shortcuts);
  return atDefaultChord(omni) && sharesCtrlWithShell(omni.key) ? ALIASES.omni[0] : undefined;
}

function toShortcut(s: ShortcutDefault): Shortcut {
  return { ...s, key: s.defaultKey, secondary: { ...UNBOUND_ALIAS } };
}

interface ShortcutStore {
  shortcuts: Shortcut[];
  shortcutsUpdatedAt: string;
  /** Runtime-only plugin shortcut definitions (plugins register them on load). */
  pluginShortcuts: PluginShortcut[];
  /** Persisted user bindings for plugin shortcuts, keyed by prefixed id; null records a reset so it syncs. */
  pluginBindings: Record<string, ShortcutAlias | null>;
  registerPluginShortcut: (shortcut: PluginShortcut) => () => void;
  clearPluginShortcuts: (pluginId: string) => void;
  setKey: (id: string, key: string, ctrl: boolean, shift: boolean, alt: boolean, slot?: ShortcutSlot) => void;
  reset: (id: string) => void;
  resetAll: () => void;
}

export const useShortcutStore = create<ShortcutStore>()(
  persist(
    (set, get) => ({
      shortcuts: DEFAULTS.map(toShortcut),
      shortcutsUpdatedAt: new Date(0).toISOString(),
      pluginShortcuts: [],
      pluginBindings: {},

      registerPluginShortcut: (shortcut) => {
        set((s) => ({
          pluginShortcuts: [...s.pluginShortcuts.filter((p) => p.id !== shortcut.id), shortcut],
        }));
        return () => {
          set((s) => ({
            pluginShortcuts: s.pluginShortcuts.filter((p) => p !== shortcut),
          }));
        };
      },

      clearPluginShortcuts: (pluginId) => {
        set((s) => ({
          pluginShortcuts: s.pluginShortcuts.filter((p) => p.pluginId !== pluginId),
        }));
      },

      setKey: (id, key, ctrl, shift, alt, slot = 1) => {
        const alias: ShortcutAlias = { key: normalizeShortcutKey(key), ctrl, shift, alt };
        const isCore = get().shortcuts.some((sc) => sc.id === id);
        if (slot === 2 && !isTabShortcutId(id)) return;
        if (slot === 2 && key && !isPluginChordAllowed(alias)) return;
        if (!isCore && (!id.includes(":") || (key && !isPluginChordAllowed(alias)))) return;
        set((s) => isCore
          ? {
              shortcutsUpdatedAt: settingsStamp(),
              shortcuts: s.shortcuts.map((sc) => sc.id === id
                ? slot === 2 ? { ...sc, secondary: alias } : { ...sc, ...alias }
                : sc),
            }
          : { shortcutsUpdatedAt: settingsStamp(), pluginBindings: { ...s.pluginBindings, [id]: alias } });
        pushSettingsChange();
      },

      reset: (id) => {
        set((s) => {
          if (s.shortcuts.some((sc) => sc.id === id)) {
            return {
              shortcutsUpdatedAt: settingsStamp(),
              shortcuts: s.shortcuts.map((sc) => {
                if (sc.id !== id) return sc;
                const def = DEFAULTS.find((d) => d.id === id)!;
                return { ...sc, ...toShortcut(def) };
              }),
            };
          }
          return { shortcutsUpdatedAt: settingsStamp(), pluginBindings: { ...s.pluginBindings, [id]: null } };
        });
        pushSettingsChange();
      },

      resetAll: () => {
        set((s) => ({
          shortcuts: DEFAULTS.map(toShortcut),
          shortcutsUpdatedAt: settingsStamp(),
          pluginBindings: Object.fromEntries(Object.keys(s.pluginBindings).map((id) => [id, null])),
        }));
        pushSettingsChange();
      },
    }),
    {
      name: "voltius-shortcuts",
      // Bump on every DEFAULTS addition: migrate is what merges new entries into a persisted set.
      version: 15,
      partialize: (s) => ({
        shortcuts: s.shortcuts,
        shortcutsUpdatedAt: s.shortcutsUpdatedAt,
        pluginBindings: s.pluginBindings,
      }),
      // v5: label/description (literal English strings) → labelKey/descriptionKey
      // (i18n keys resolved at render time). Re-derive keys from `id`; drop the
      // stale literal fields so old English text can't linger in persisted state.
      migrate: (persisted, version) => {
        const state = persisted as StoredShortcutState | undefined;
        if (version < 5 && state?.shortcuts) {
          state.shortcuts = state.shortcuts.map((sc) => {
            const { label: _label, description: _description, ...rest } = sc;
            const def = DEFAULTS.find((d) => d.id === sc.id);
            return { ...rest, labelKey: def?.labelKey ?? "", descriptionKey: def?.descriptionKey ?? "" };
          });
        }
        // Shortcuts added after a user first persisted their set would otherwise
        // never appear, because persist replaces the array rather than merging it.
        if (state?.shortcuts) {
          for (const sc of state.shortcuts) {
            if (!sc.secondary || typeof sc.secondary !== "object") sc.secondary = { ...UNBOUND_ALIAS };
            if (isTabShortcutId(String(sc.id))) {
              sc.labelKey = "settings.shortcuts.items.tab.label";
              sc.descriptionKey = "settings.shortcuts.items.tab.desc";
            }
          }
          const present = new Set(state.shortcuts.map((sc) => sc.id as string));
          for (const def of DEFAULTS) {
            if (present.has(def.id)) continue;
            const next = toShortcut(def);
            // A new default never takes a chord the user already gave to
            // another shortcut (including an explicit plugin binding).
            if (yieldsToUserChord(def.id) && def.defaultKey && chordHeld(state.shortcuts, state.pluginBindings, chordOfDefault(def), def.id)) {
              next.key = "";
              next.ctrl = false;
              next.shift = false;
              next.alt = false;
            }
            state.shortcuts.push(next as unknown as StoredShortcut);
          }
          if (version < 12) giveNewWindowItsChord(state.shortcuts, state.pluginBindings);
        }
        return state as unknown as ShortcutStore;
      },
    },
  ),
);

// Single-char letter keys normalize case so Ctrl+Shift+H matches defaultKey "h"
export function normalizeShortcutKey(k: string): string {
  return k.length === 1 ? k.toLowerCase() : k;
}

type StoredShortcut = Record<string, unknown>;
type StoredPluginBindings = Record<string, ShortcutAlias | null | undefined>;
type StoredShortcutState = { shortcuts?: StoredShortcut[]; pluginBindings?: StoredPluginBindings };

const aliasOfStored = (sc: Record<string, unknown>): ShortcutAlias => ({
  key: String(sc.key ?? ""),
  ctrl: sc.ctrl === true,
  shift: sc.shift === true,
  alt: sc.alt === true,
});

export const chordOfDefault = (def: ShortcutDefault): ShortcutAlias =>
  ({ key: def.defaultKey, ctrl: def.ctrl, shift: def.shift, alt: def.alt });

function holdsDefault(sc: StoredShortcut, def: ShortcutDefault) {
  return sameChord(aliasOfStored(sc), chordOfDefault(def));
}

/** Whether any stored shortcut, fixed alias, secondary slot or plugin binding holds `chord`. */
export function chordHeld(
  shortcuts: StoredShortcut[],
  pluginBindings: StoredPluginBindings | undefined,
  chord: ShortcutAlias,
  exceptId?: string,
): boolean {
  const holds = (alias: ShortcutAlias | null | undefined) => !!alias && alias.key !== "" && sameChord(alias, chord);
  const storedHolds = (sc: StoredShortcut) => {
    const secondary = sc.secondary && typeof sc.secondary === "object" ? sc.secondary as ShortcutAlias : undefined;
    return holds(aliasOfStored(sc)) || holds(secondary) || (ALIASES[String(sc.id)]?.some(holds) ?? false);
  };
  return shortcuts.some((sc) => sc.id !== exceptId && storedHolds(sc))
    || Object.entries(pluginBindings ?? {}).some(([id, alias]) => id !== exceptId && holds(alias));
}

/** Notes used to own New window's chord: move it when it still does, and never take a chord the user gave to anything else. */
function giveNewWindowItsChord(shortcuts: StoredShortcut[], pluginBindings?: StoredPluginBindings) {
  const notesDef = getDefaultShortcut("panel-notes")!;
  const windowDef = getDefaultShortcut("new-window")!;
  const taken = (def: ShortcutDefault, except?: StoredShortcut) =>
    chordHeld(shortcuts, pluginBindings, chordOfDefault(def), typeof except?.id === "string" ? except.id : undefined);
  const notes = shortcuts.find((sc) => sc.id === "panel-notes");
  const newWindow = shortcuts.find((sc) => sc.id === "new-window");
  if (notes && holdsDefault(notes, windowDef) && !taken(notesDef, notes)) {
    Object.assign(notes, { key: notesDef.defaultKey, ctrl: notesDef.ctrl, shift: notesDef.shift, alt: notesDef.alt });
  }
  if (newWindow && taken(windowDef, newWindow)) Object.assign(newWindow, { key: "", ctrl: false, shift: false, alt: false });
}

function aliasModifiersMatch(alias: ShortcutAlias, e: KeyboardEvent): boolean {
  if (!alias.key || secondaryModifier(e)) return false;
  const ctrl = primaryModifier(e);
  return ctrl === alias.ctrl && e.altKey === (alias.alt ?? false);
}

/** Match by the logical key and shift state. */
export function matchShortcutAliasExact(alias: ShortcutAlias, e: KeyboardEvent): boolean {
  if (!aliasModifiersMatch(alias, e)) return false;
  return e.shiftKey === alias.shift && normalizeShortcutKey(chordKey(e)) === normalizeShortcutKey(alias.key);
}

/**
 * Match a shortcut, including a physical Digit-row fallback for layouts (AZERTY,
 * Czech) where Ctrl/Cmd+digit arrives as another character or needs Shift.
 */
export function matchShortcutAlias(alias: ShortcutAlias, e: KeyboardEvent): boolean {
  if (matchShortcutAliasExact(alias, e)) return true;
  if (!aliasModifiersMatch(alias, e) || alias.shift || !/^[0-9]$/.test(alias.key)) return false;
  // With Shift only when it types the digit itself (AZERTY, Czech). On QWERTY, Ctrl+Shift+2 is Ctrl+@.
  if (e.shiftKey && e.key !== alias.key) return false;
  return e.code === `Digit${alias.key}`;
}

export function matchShortcut(id: string, e: KeyboardEvent): boolean {
  const state = useShortcutStore.getState();
  const plugin = state.pluginShortcuts.find((p) => p.id === id);
  if (plugin) return matchShortcutAlias(pluginShortcutAlias(state, plugin), e);
  const sc = state.shortcuts.find((s) => s.id === id);
  if (!sc || secondaryModifier(e)) return false;
  return matchShortcutAlias(sc, e)
    || matchShortcutAlias(sc.secondary ?? UNBOUND_ALIAS, e)
    || (ALIASES[id]?.some((alias) => matchShortcutAlias(alias, e)) ?? false);
}

/**
 * A focused terminal should leave this chord to the shell: the shortcut is
 * unchanged from its shipped chord, that chord is Ctrl-based on this platform,
 * and the event is that chord — not a second binding the user added. Cmd chords
 * and chords the user picked stay with the app. Same rule as Omni Search's
 * default Ctrl+K (#1271).
 */
export function defaultChordGoesToShell(id: string, e: KeyboardEvent): boolean {
  if (e.shiftKey || e.metaKey) return false;
  const sc = useShortcutStore.getState().shortcuts.find((s) => s.id === id);
  return !!sc && atDefaultChord(sc) && sharesCtrlWithShell(sc.key) && matchShortcutAlias(sc, e);
}

/** Omni Search in a focused terminal: the default Ctrl+K and F1 go to the shell, a chord the user chose does not. */
export function matchOmniInTerminal(e: KeyboardEvent): boolean {
  if (!matchShortcut("omni", e)) return false;
  if (e.shiftKey || e.metaKey) return true;
  const omni = omniOf(useShortcutStore.getState().shortcuts);
  return !atDefaultChord(omni) && matchShortcutAlias(omni, e);
}

export type SessionShortcut = readonly [id: string, run: (sessionId: string) => void];

/** Runs the first matching shortcut's action on keydown; true when one matched, even with no session. */
export function runSessionShortcut(actions: readonly SessionShortcut[], e: KeyboardEvent, sessionId: string | null): boolean {
  for (const [id, run] of actions) {
    if (!matchShortcut(id, e)) continue;
    if (e.type === "keydown" && sessionId) run(sessionId);
    return true;
  }
  return false;
}

/** An app-wide desktop action: claims the chord's repeats and keyup, runs once; true when `e` was the chord. */
export function runDesktopShortcut(id: string, e: KeyboardEvent, run: () => void): boolean {
  if (isMobileShell() || !matchShortcut(id, e)) return false;
  if (e.type === "keydown" && !e.repeat) run();
  return true;
}

function aliasOf(state: ShortcutStore, id: string): ShortcutAlias | undefined {
  const plugin = state.pluginShortcuts.find((p) => p.id === id);
  if (plugin) return pluginShortcutAlias(state, plugin);
  return state.shortcuts.find((s) => s.id === id);
}

export function getShortcutHint(id: string): string | undefined {
  const alias = aliasOf(useShortcutStore.getState(), id);
  return alias ? formatShortcut(alias) : undefined;
}

export function useShortcutHint(id: string): string | undefined {
  const alias = useShortcutStore((s) => aliasOf(s, id));
  return alias ? formatShortcut(alias) : undefined;
}

/** Primary and optional secondary chords, each formatted; empty when neither is bound. */
export function formatShortcutBindings(primary: ShortcutAlias, secondary?: ShortcutAlias): string {
  return [formatShortcut(primary), secondary ? formatShortcut(secondary) : ""].filter(Boolean).join(" / ");
}

/** Empty for a shortcut the user has no chord for. */
export function formatShortcut(sc: ShortcutAlias): string {
  if (!sc.key) return "";
  const parts: string[] = [];
  if (sc.ctrl) parts.push(primaryModifierLabel(sc.key, sc.alt));
  if (sc.alt) parts.push("Alt");
  if (sc.shift) parts.push("Shift");
  parts.push(sc.key === " " ? "Space" : sc.key.length === 1 ? sc.key.toUpperCase() : sc.key);
  return parts.join("+");
}
