import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { OmniRow, OmniTile } from "@/components/omni/OmniRow";
import { KeyHint, OmniSection, OmniShell } from "@/components/omni/OmniShell";
import { VaultBadge } from "@/components/shared/VaultBadge";
import { usePasswordEntries, type PasswordRow } from "@/hooks/usePasswordEntries";
import { focusSession } from "@/hooks/useTerminal";
import { insertPassword } from "@/services/passwordPicker";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { useWindowDocument, useWorkspaceWindow, windowOf } from "@/stores/workspaceWindowScope";
import { isRunnableSession } from "@/utils/sessionType";

/** Resolves once Enter is let go in `doc`. macOS reports no release of a key while Cmd is held, and a window that
 *  loses the focus sees none at all. */
const enterReleased = (doc: Document) => new Promise<void>((resolve) => {
  const listening = new AbortController();
  const options = { capture: true, signal: listening.signal };
  const done = () => {
    listening.abort();
    resolve();
  };
  doc.addEventListener("keyup", (e) => { if (e.key === "Enter" || e.key === "Meta") done(); }, options);
  windowOf(doc).addEventListener("blur", (e) => { if (e.target === e.currentTarget) done(); }, options);
});

/** Long enough for the second press of a double Enter to miss the terminal. */
const DOUBLE_ENTER_MS = 500;

const rowId = (idx: number) => `password-row-${idx}`;

export default function PasswordPicker({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  // The row's key, not its position: a sync can add or remove rows while the list is open.
  const [picked, setPicked] = useState<string | null>(null);
  const { groups, rows, emptyText, showVault } = usePasswordEntries(sessionId, query);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  if (picked === null && rows.length > 0) setPicked(rows[0].key);
  const selected = rows.findIndex((r) => r.key === picked);
  const title = t("terminal.passwordPicker.title");

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const active = useSessionStore((s) => s.activeSessionId);
  const [openedOn] = useState(active);
  const sessionStore = useSessionStore.forWindow(useWorkspaceWindow());
  const doc = useWindowDocument();
  const running = useSessionStore((s) => s.sessions.some((x) => x.id === sessionId && isRunnableSession(x)));
  const inTerminal = useUIStore((s) => s.activeNav === "terminal");
  const outOfSight = active !== openedOn || !running || !inTerminal;
  useEffect(() => { if (outOfSight) onClose(); }, [outOfSight, onClose]);

  const close = () => {
    onClose();
    focusSession(sessionId);
  };
  const pick = (row: PasswordRow | undefined, execute: boolean, released?: () => Promise<void>) => {
    if (!row || row.entry.denied) return;
    onClose();
    // Not before the password is typed: a held or second Enter would answer the prompt with an empty line.
    void Promise.all([insertPassword(sessionId, row.entry.ref, execute), released?.()]).then(async ([asking]) => {
      if (asking) await new Promise((resolve) => setTimeout(resolve, DOUBLE_ENTER_MS));
      const untouched = sessionStore.getState().activeSessionId === openedOn && doc.activeElement === doc.body;
      if (untouched) focusSession(sessionId);
    });
  };
  const move = (step: number) => {
    const from = selected < 0 && step < 0 ? 0 : selected;
    if (rows.length) setPicked(rows[(from + step + rows.length) % rows.length].key);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const act = { Escape: close, ArrowDown: () => move(1), ArrowUp: () => move(-1), Enter: () => pick(rows[selected], !e.shiftKey, () => enterReleased(doc)) }[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  };

  return (
    <OmniShell label={title} onClose={close} seeThrough>
      <div className="flex items-center gap-3 px-4 py-3 border-b border-b-(--t-border)">
        <Icon icon="lucide:search" width={16} className="text-(--t-accent) shrink-0" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setPicked(null); }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-label={title}
          aria-expanded
          aria-controls="password-listbox"
          aria-autocomplete="list"
          aria-activedescendant={selected >= 0 ? rowId(selected) : undefined}
          placeholder={t("terminal.passwordPicker.search")}
          className="flex-1 bg-transparent text-sm outline-hidden text-(--t-text-primary)"
        />
      </div>
      <div ref={listRef} id="password-listbox" role="listbox" aria-label={title} className="overflow-y-auto py-1.5" style={{ maxHeight: "420px" }}
        onMouseDown={(e) => e.preventDefault()}>
        {groups.map((g, gi) => (
          <OmniSection key={g.title} title={g.title} first={gi === 0}>
            {g.rows.map((row) => {
              const idx = rows.indexOf(row);
              return (
                <OmniRow
                  key={row.key}
                  id={rowId(idx)}
                  idx={idx}
                  selected={idx === selected}
                  disabled={row.entry.denied}
                  leading={<OmniTile icon={row.icon} />}
                  label={row.title}
                  detail={row.entry.denied ? t("terminal.passwordPicker.denied") : row.detail}
                  trailing={showVault && <VaultBadge vaultId={row.entry.vaultId} />}
                  onPick={() => pick(row, true)}
                  onHover={() => setPicked(row.key)}
                />
              );
            })}
          </OmniSection>
        ))}
        {rows.length === 0 && <p className="px-4 py-6 text-sm text-center text-(--t-text-dim)">{emptyText}</p>}
      </div>
      <div className="border-t border-t-(--t-border) px-4 py-2 flex items-center gap-4 text-xs text-(--t-text-dim)">
        <KeyHint keys="↑↓" label={t("omni.hints.move")} />
        <KeyHint keys="↵" label={t("terminal.passwordPicker.insertEnter")} />
        <KeyHint keys="⇧↵" label={t("terminal.passwordPicker.insertOnly")} />
        <span className="ml-auto"><KeyHint keys="Esc" label={t("omni.hints.close")} /></span>
      </div>
    </OmniShell>
  );
}
