import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import {
  useShortcutStore,
  formatShortcut,
  getAliases,
  getDefaultShortcut,
  isPluginChordAllowed,
  isTabShortcutId,
  normalizeShortcutKey,
  omniTerminalAlias,
  pluginDefaultAlias,
  pluginShortcutAlias,
  shortcutParams,
  sameChord,
  TAB_SHORTCUT_COUNT,
  tabShortcutId,
  UNBOUND_ALIAS,
  type ShortcutAlias,
  type ShortcutSlot,
} from "@/stores/shortcutStore";
import { useFilterShortcut } from "@/components/shared/ToolbarViewControls";
import { REVEAL } from "@/components/shared/CardActionButton";
import { DirtyDot, ResetButton, SETTINGS_SURFACE } from "./shared";
import { searchMatcher } from "@/utils/search";
import { chordKey, primaryModifier, secondaryModifier } from "@/utils/primaryModifier";
import { useWindowView } from "@/stores/workspaceWindowScope";

const BLOCKED_KEYS = new Set(["Escape", "Tab"]);

type Group = { id: string; ids: string[]; pluginName?: string };

const TAB_POSITION_IDS = Array.from({ length: TAB_SHORTCUT_COUNT }, (_, i) => tabShortcutId(i + 1));

const GROUPS: Group[] = [
  { id: "global",     ids: ["omni", "shortcuts", "themes", "new-window"] },
  { id: "tabs",       ids: ["new-tab", "open-local-terminal", "duplicate-session", "duplicate-session-split", "close-tab", "next-tab", "prev-tab", ...TAB_POSITION_IDS] },
  { id: "navigation", ids: ["sidebar", "filter"] },
  { id: "editing",    ids: ["delete", "rename", "undo", "redo"] },
];

interface Row {
  id: string;
  label: string;
  description: string;
  alias: ShortcutAlias;
  defaultAlias: ShortcutAlias;
  secondary: ShortcutAlias;
  supportsSecondary: boolean;
  aliases: ShortcutAlias[];
}

interface Recording {
  id: string;
  slot: ShortcutSlot;
}

function matchesSearch(row: Row, q: string): boolean {
  return searchMatcher(q)(
    row.label,
    row.description,
    formatShortcut(row.alias),
    formatShortcut(row.secondary),
    ...row.aliases.map(formatShortcut),
  );
}

export default function ShortcutsSection() {
  const view = useWindowView();
  const { t, i18n } = useTranslation();
  const { shortcuts, pluginShortcuts, pluginBindings, setKey, reset, resetAll } = useShortcutStore();
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [conflict, setConflict] = useState<Recording | null>(null);
  const [conflictNote, setConflictNote] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(searchRef);

  const rows = useMemo<Row[]>(() => {
    const omniInTerminal = omniTerminalAlias(shortcuts);
    const core: Row[] = shortcuts.map((sc) => {
      const def = getDefaultShortcut(sc.id);
      const params = shortcutParams(sc.id);
      const description = params ? t(sc.descriptionKey, params) : t(sc.descriptionKey);
      return {
        id: sc.id,
        label: params ? t(sc.labelKey, params) : t(sc.labelKey),
        description: sc.id === "omni" && omniInTerminal
          ? t("settings.shortcuts.descInTerminal", { desc: description, chord: formatShortcut(omniInTerminal) })
          : description,
        alias: sc,
        defaultAlias: def
          ? { key: def.defaultKey, ctrl: def.ctrl, shift: def.shift, alt: def.alt }
          : sc,
        secondary: sc.secondary ?? UNBOUND_ALIAS,
        supportsSecondary: isTabShortcutId(sc.id),
        aliases: getAliases(sc.id) ?? [],
      };
    });
    const bindings = { shortcuts, pluginShortcuts, pluginBindings };
    const plugins: Row[] = pluginShortcuts.map((def) => ({
      id: def.id,
      label: def.label(),
      description: def.description(),
      alias: pluginShortcutAlias(bindings, def),
      defaultAlias: pluginDefaultAlias(bindings, def),
      secondary: UNBOUND_ALIAS,
      supportsSecondary: false,
      aliases: [],
    }));
    return [...core, ...plugins];
  }, [shortcuts, pluginShortcuts, pluginBindings, t, i18n.language]);

  const grouped = useMemo(() => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const known = new Set(GROUPS.flatMap((g) => g.ids));
    const extras = shortcuts.filter((sc) => !known.has(sc.id)).map((sc) => sc.id);
    const groups: Group[] = [
      ...GROUPS,
      ...(extras.length ? [{ id: "other", ids: extras }] : []),
      ...[...new Map(pluginShortcuts.map((p) => [p.pluginId, p.pluginName]))].map(([pluginId, pluginName]) => ({
        id: `plugin:${pluginId}`,
        ids: pluginShortcuts.filter((p) => p.pluginId === pluginId).map((p) => p.id),
        pluginName,
      })),
    ];

    return groups
      .map((g) => ({
        ...g,
        items: g.ids
          .map((id) => byId.get(id))
          .filter((row): row is Row => !!row)
          .filter((row) => matchesSearch(row, query)),
      }))
      .filter((g) => g.items.length > 0);
  }, [rows, shortcuts, pluginShortcuts, query]);

  const totalMatches = grouped.reduce((n, g) => n + g.items.length, 0);

  useEffect(() => {
    if (!recording) return;
    const handle = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setRecording(null);
        setConflict(null);
        setConflictNote(null);
        return;
      }
      if (BLOCKED_KEYS.has(e.key)) return;
      if (["Control", "Meta", "Shift", "Alt"].includes(e.key)) return;

      e.preventDefault();
      e.stopPropagation();
      setConflict(null);
      setConflictNote(null);
      // Keep recording and flag the row being edited; a conflicting row may be scrolled out of view.
      const refuse = (note: string) => {
        setConflict(recording);
        setConflictNote(note);
      };
      if (secondaryModifier(e)) {
        refuse(t("settings.shortcuts.unsupportedModifier"));
        return;
      }

      const chord: ShortcutAlias = {
        key: normalizeShortcutKey(chordKey(e)), ctrl: primaryModifier(e), shift: e.shiftKey, alt: e.altKey,
      };
      const isPlugin = pluginShortcuts.some((p) => p.id === recording.id);
      if ((isPlugin || isTabShortcutId(recording.id)) && !isPluginChordAllowed(chord)) {
        refuse(t("settings.shortcuts.modifierRequired"));
        return;
      }

      const existing = rows.find((row) => {
        const chords = row.id === recording.id
          ? [recording.slot === 1 ? row.secondary : row.alias]
          : [row.alias, row.secondary, ...row.aliases];
        return chords.some((alias) => sameChord(alias, chord));
      });
      if (existing) {
        refuse(`${t("settings.shortcuts.conflict")}: ${existing.label}`);
        return;
      }

      setKey(recording.id, chord.key, chord.ctrl, chord.shift, chord.alt, recording.slot);
      setRecording(null);
      setConflict(null);
      setConflictNote(null);
    };

    view.addEventListener("keydown", handle, true);
    return () => view.removeEventListener("keydown", handle, true);
  }, [recording, rows, pluginShortcuts, setKey, view, t]);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  return (
    <div className="flex flex-col h-full">
      <div
        className="sticky top-0 z-10 px-6 pt-4 pb-3 bg-(--t-bg-toolbar) border-b border-b-(--t-border)"
      >
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Icon
              icon="lucide:search"
              width={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-(--t-text-muted) pointer-events-none"
            />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("settings.shortcuts.searchPlaceholder")}
              className="form-input w-full pl-9 pr-8 py-2 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-sm text-(--t-text-muted)"
                onMouseEnter={(e) => { e.currentTarget.style.color = "var(--t-text-bright)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.color = "var(--t-text-muted)"; }}
                title={t("settings.shortcuts.clearSearch")}
              >
                <Icon icon="lucide:x" width={12} />
              </button>
            )}
          </div>
          <button
            onClick={resetAll}
            className="px-3 py-2 rounded-lg text-xs transition-colors text-(--t-text-secondary) bg-(--t-bg-input) border border-(--t-border)"
            onMouseEnter={(e) => {
              e.currentTarget.style.color = "var(--t-text-bright)";
              e.currentTarget.style.background = "var(--t-bg-input-hover)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = "var(--t-text-secondary)";
              e.currentTarget.style.background = "var(--t-bg-input)";
            }}
            title={t("settings.shortcuts.resetAllTitle")}
          >
            {t("settings.shortcuts.resetAll")}
          </button>
        </div>
        <div className="mt-2.5 flex items-center justify-between text-xs">
          <span
            style={{
              color: conflict
                ? "var(--t-status-error)"
                : recording
                  ? "var(--t-accent)"
                  : "var(--t-text-muted)",
              fontWeight: recording ? 500 : 400,
            }}
          >
            {conflict
              ? (conflictNote ?? t("settings.shortcuts.conflict"))
              : recording
                ? t("settings.shortcuts.statusRecording")
                : t("settings.shortcuts.statusIdle")}
          </span>
          {query && (
            <span className="text-(--t-text-muted)">
              {t("settings.shortcuts.result", { count: totalMatches })}
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
        {grouped.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3 text-(--t-text-muted)">
            <Icon icon="lucide:search-x" width={32} />
            <p className="text-sm">{t("settings.shortcuts.noMatch", { query })}</p>
          </div>
        ) : (
          grouped.map((group) => (
            <div key={group.id}>
              <h3 className="text-2xs font-bold uppercase section-label tracking-widest mb-2 px-1 text-(--t-text-secondary)">
                {group.pluginName !== undefined ? `${t("settings.shortcuts.group.plugins")} · ${group.pluginName}` : t(`settings.shortcuts.group.${group.id}`)}
              </h3>
              <div
                className={`overflow-hidden ${SETTINGS_SURFACE}`}
              >
                {group.items.map((row, idx) => {
                  const rowRecording = recording?.id === row.id;
                  const modified = !sameChord(row.alias, row.defaultAlias)
                    || !sameChord(row.secondary, UNBOUND_ALIAS);
                  const aliases = row.aliases;
                  const slots: Array<{ slot: ShortcutSlot; alias: ShortcutAlias }> = row.supportsSecondary
                    ? [{ slot: 1, alias: row.alias }, { slot: 2, alias: row.secondary }]
                    : [{ slot: 1, alias: row.alias }];
                  return (
                    <div
                      key={row.id}
                      data-shortcut-row={row.id}
                      className="flex items-center gap-3 px-4 py-3 group transition-colors"
                      style={{
                        borderTop: idx === 0 ? undefined : "1px solid var(--t-bg-base)",
                        background: rowRecording ? "var(--t-bg-card-hover)" : undefined,
                      }}
                      onMouseEnter={(e) => {
                        if (!rowRecording) e.currentTarget.style.background = "var(--t-bg-card-hover)";
                      }}
                      onMouseLeave={(e) => {
                        if (!rowRecording) e.currentTarget.style.background = "";
                      }}
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-(--t-text-bright) truncate">
                          {row.label}
                        </p>
                        <p className="text-xs mt-0.5 text-(--t-text-muted) truncate">
                          {row.description}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {modified && <ResetButton onReset={() => reset(row.id)} />}
                        {modified && <DirtyDot />}

                        {slots.map(({ slot, alias }) => {
                          const isRecording = recording?.id === row.id && recording.slot === slot;
                          const isConflict = conflict?.id === row.id && conflict.slot === slot;
                          return (
                            <div key={slot} className="flex items-center gap-1">
                              {alias.key && !isRecording && (
                                <button
                                  type="button"
                                  onClick={() => { setKey(row.id, "", false, false, false, slot); setConflict(null); setConflictNote(null); }}
                                  className={`p-1 rounded-sm transition-opacity ${REVEAL} text-(--t-text-muted)`}
                                  title={t("settings.shortcuts.clearShortcut")}
                                  aria-label={t("settings.shortcuts.clearShortcut")}
                                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--t-text-bright)"; }}
                                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--t-text-muted)"; }}
                                >
                                  <Icon icon="lucide:x" width={11} />
                                </button>
                              )}
                              <button
                                data-shortcut-id={row.id}
                                data-shortcut-slot={slot}
                                onClick={() => {
                                  const next = isRecording ? null : { id: row.id, slot };
                                  setRecording(next);
                                  setConflict(null);
                                  setConflictNote(null);
                                }}
                                className={`rounded-md text-2xs font-mono leading-none transition-colors${isRecording || isConflict ? "" : " hover-edge"}`}
                                style={{
                                  background: isRecording || isConflict
                                    ? "transparent"
                                    : "var(--t-bg-base)",
                                  border: `1px solid ${
                                    isConflict
                                      ? "var(--t-status-error)"
                                      : isRecording
                                        ? "var(--t-accent)"
                                        : "var(--t-border)"
                                  }`,
                                  color: isConflict
                                    ? "var(--t-status-error)"
                                    : isRecording
                                      ? "var(--t-accent)"
                                      : "var(--t-text-primary)",
                                  padding: "5px 9px",
                                  minWidth: "92px",
                                  textAlign: "center",
                                  letterSpacing: "0.02em",
                                }}
                                onMouseEnter={(e) => {
                                  if (!isRecording && !isConflict) {
                                    e.currentTarget.style.color = "var(--t-text-bright)";
                                  }
                                }}
                                onMouseLeave={(e) => {
                                  if (!isRecording && !isConflict) {
                                    e.currentTarget.style.color = "var(--t-text-primary)";
                                  }
                                }}
                                title={isConflict ? (conflictNote ?? t("settings.shortcuts.conflict")) : isRecording ? t("settings.shortcuts.bindingRecordingTitle") : t("settings.shortcuts.bindingIdleTitle")}
                              >
                                {isConflict ? t("settings.shortcuts.conflict") : isRecording ? t("settings.shortcuts.pressKey") : formatShortcut(alias) || t("settings.shortcuts.unbound")}
                              </button>
                            </div>
                          );
                        })}

                        {aliases.map((alias) => (
                          <span
                            key={formatShortcut(alias)}
                            title={t("settings.shortcuts.aliasTitle")}
                            className="rounded-md text-2xs font-mono leading-none text-(--t-text-muted)"
                            style={{
                              background: "var(--t-bg-base)",
                              border: "1px solid var(--t-border)",
                              padding: "5px 9px",
                              letterSpacing: "0.02em",
                            }}
                          >
                            {formatShortcut(alias)}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
