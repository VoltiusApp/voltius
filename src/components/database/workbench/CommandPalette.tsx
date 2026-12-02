// Workbench command palette (Ctrl+K): one search over open tabs, recent
// objects, the database catalog (tables, views, routines, columns), saved
// queries and actions. Arrow keys move, Enter runs, Escape closes.
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { PALETTE_GROUPS, rankPalette, type PaletteItem } from "./paletteModel";
import { useSessionHost } from "./sessionHost";
import { usePaletteItems } from "./usePaletteItems";

function PaletteRow({
  item,
  selected,
  domId,
  onHover,
  onRun,
}: {
  item: PaletteItem;
  selected: boolean;
  domId: string;
  onHover: () => void;
  onRun: () => void;
}) {
  return (
    <div
      id={domId}
      role="option"
      aria-selected={selected}
      onMouseMove={onHover}
      onClick={onRun}
      className={`flex items-center gap-2.5 h-8 mx-1.5 px-2.5 rounded-md cursor-pointer text-[13px] ${
        selected ? "bg-[color-mix(in_srgb,var(--t-accent)_18%,transparent)] text-(--t-text-bright)" : "text-(--t-text-primary)"
      }`}
    >
      <Icon icon={item.icon} width={15} className={`shrink-0 ${selected ? "text-(--t-accent)" : "text-(--t-text-dim)"}`} />
      <span className="truncate">{item.label}</span>
      {item.detail && <span className="truncate text-xs text-(--t-text-dim)">{item.detail}</span>}
      {item.shortcut && (
        <kbd className="ml-auto shrink-0 px-1.5 py-px rounded-sm font-mono text-[10.5px] bg-(--t-bg-elevated) border border-(--t-border) text-(--t-text-dim)">
          {item.shortcut}
        </kbd>
      )}
    </div>
  );
}

export function CommandPalette({
  session,
  onClose,
  onShowShortcuts,
}: {
  session: WorkbenchSession;
  onClose: () => void;
  onShowShortcuts: () => void;
}) {
  const { t } = useTranslation();
  const host = useSessionHost();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const extra = useMemo(() => ({ showShortcuts: onShowShortcuts }), [onShowShortcuts]);
  const { items, searching, searchError } = usePaletteItems(session, query, host, extra);
  const ranked = useMemo(() => rankPalette(items, query), [items, query]);
  const selected = Math.min(index, Math.max(0, ranked.length - 1));
  const optionId = (i: number) => "db-palette-" + session.id + "-" + i;

  useEffect(() => {
    const previous = document.activeElement;
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    document.getElementById(optionId(selected))?.scrollIntoView({ block: "nearest" });
    // optionId only depends on the session id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const run = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const step = (delta: number) => {
      e.preventDefault();
      if (ranked.length) setIndex((selected + delta + ranked.length) % ranked.length);
    };
    if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") step(-1);
    else if (e.key === "Enter") {
      e.preventDefault();
      run(ranked[selected]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  let position = 0;
  const groups = PALETTE_GROUPS.map((group) => ({ group, items: ranked.filter((i) => i.group === group) }));
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-center bg-black/30" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("database.workbench.palette.title")}
        data-db-overlay="palette"
        onMouseDown={(e) => e.stopPropagation()}
        className="surface-float mt-[12vh] h-fit max-h-[70vh] w-[min(42rem,calc(100vw-2rem))] flex flex-col overflow-hidden"
      >
        <div className="flex items-center gap-2 h-11 px-3 shrink-0 border-b border-(--t-border)">
          <Icon icon="lucide:search" width={16} className="shrink-0 text-(--t-text-dim)" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={onKeyDown}
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls={"db-palette-list-" + session.id}
            aria-activedescendant={ranked.length ? optionId(selected) : undefined}
            placeholder={t("database.workbench.palette.placeholder", { name: session.database || session.name })}
            className="flex-1 min-w-0 bg-transparent text-sm text-(--t-text-primary) placeholder:text-(--t-text-dim) outline-hidden"
          />
          {searching && <Icon icon="lucide:loader-circle" width={14} className="shrink-0 animate-spin text-(--t-text-dim)" />}
        </div>
        <div id={"db-palette-list-" + session.id} role="listbox" className="flex-1 min-h-0 overflow-y-auto py-1.5">
          {groups.map(({ group, items: groupItems }) =>
            groupItems.length ? (
              <div key={group} role="group" aria-label={t("database.workbench.palette.groups." + group)}>
                <div className="px-4 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-(--t-text-dim)">
                  {t("database.workbench.palette.groups." + group)}
                </div>
                {groupItems.map((item) => {
                  const at = position++;
                  return (
                    <PaletteRow
                      key={item.id}
                      item={item}
                      domId={optionId(at)}
                      selected={at === selected}
                      onHover={() => {
                        if (at !== selected) setIndex(at);
                      }}
                      onRun={() => run(item)}
                    />
                  );
                })}
              </div>
            ) : null,
          )}
          {!ranked.length && (
            <p className="px-4 py-6 text-center text-xs text-(--t-text-dim)">
              {searching ? t("database.workbench.palette.searching") : t("database.workbench.palette.noResults")}
            </p>
          )}
          {searchError && (
            <p role="alert" className="mx-4 my-2 text-xs text-(--t-status-error) break-words">
              {t("database.workbench.palette.searchFailed", { error: searchError })}
            </p>
          )}
        </div>
        <div className="flex items-center gap-4 h-7 px-3 shrink-0 border-t border-(--t-border) text-[11px] text-(--t-text-dim)">
          <span>↑↓ {t("database.workbench.palette.hintMove")}</span>
          <span>Enter {t("database.workbench.palette.hintRun")}</span>
          <span>Esc {t("database.workbench.palette.hintClose")}</span>
          {query.trim().length < 2 && <span className="ml-auto">{t("database.workbench.palette.hintSearch")}</span>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
