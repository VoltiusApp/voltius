// Keyboard shortcut overview of the workbench (status bar "keyboard" button or
// Ctrl+/ outside an editor). Shell chords come from the shortcut table; editor
// and grid chords document what those views bind.
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { primaryModifierLabel } from "@/utils/primaryModifier";
import { shortcutLabel, type WorkbenchShortcut } from "./shortcuts";

interface Entry {
  id: string;
  keys: string;
}

function groups(): { id: string; entries: Entry[] }[] {
  const mod = primaryModifierLabel("k");
  const shell = (id: WorkbenchShortcut): Entry => ({ id, keys: shortcutLabel(id) });
  return [
    {
      id: "workbench",
      entries: [
        shell("palette"), shell("new-query"), shell("close-tab"), shell("next-tab"),
        shell("prev-tab"), shell("toggle-explorer"), shell("shortcuts"),
      ],
    },
    {
      id: "explorer",
      entries: [
        { id: "filter", keys: mod + "+F" },
        { id: "navigate", keys: "↑ ↓ ← →" },
        { id: "open", keys: "Enter" },
        { id: "toggle", keys: "Space" },
        { id: "menu", keys: "Shift+F10" },
      ],
    },
    {
      id: "editor",
      entries: [
        { id: "run", keys: mod + "+Enter" },
        { id: "runScript", keys: mod + "+Shift+Enter" },
        { id: "cancel", keys: "Esc" },
        { id: "explain", keys: mod + "+E" },
        { id: "format", keys: mod + "+Shift+F" },
        { id: "comment", keys: mod + "+/" },
        { id: "save", keys: mod + "+S" },
        { id: "history", keys: mod + "+H" },
      ],
    },
    {
      id: "grid",
      entries: [
        { id: "refresh", keys: "F5" },
        { id: "apply", keys: mod + "+S" },
        { id: "addRow", keys: mod + "+N" },
        { id: "duplicateRow", keys: mod + "+D" },
        { id: "deleteRow", keys: "Delete" },
        { id: "edit", keys: "F2" },
        { id: "rowDetail", keys: mod + "+Shift+D" },
      ],
    },
  ];
}

export function ShortcutsPopover({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target) || target?.closest("[data-shortcuts-toggle]")) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t("database.workbench.shortcuts.title")}
      data-db-overlay="shortcuts"
      tabIndex={-1}
      className="surface-float absolute right-2 bottom-8 z-40 w-[34rem] max-w-[calc(100%-1rem)] max-h-[75%] overflow-auto p-3 outline-hidden"
    >
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-(--t-text-dim)">
        {t("database.workbench.shortcuts.title")}
      </h2>
      <div className="grid grid-cols-2 gap-x-5 gap-y-3">
        {groups().map((group) => (
          <section key={group.id} aria-label={t("database.workbench.shortcuts.groups." + group.id)}>
            <h3 className="mb-1 text-[11px] font-semibold text-(--t-text-secondary)">
              {t("database.workbench.shortcuts.groups." + group.id)}
            </h3>
            <dl className="flex flex-col">
              {group.entries.map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-3 h-6 text-xs">
                  <dt className="truncate text-(--t-text-primary)">
                    {t("database.workbench.shortcuts.items." + entry.id)}
                  </dt>
                  <dd>
                    <kbd className="px-1.5 py-px rounded-sm font-mono text-[10.5px] whitespace-nowrap bg-(--t-bg-elevated) border border-(--t-border) text-(--t-text-secondary)">
                      {entry.keys}
                    </kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
