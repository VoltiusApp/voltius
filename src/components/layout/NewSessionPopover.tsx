import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { openWorkspaceWindow } from "@/services/terminalWindows";
import { useWindowView } from "@/stores/workspaceWindowScope";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useAllConnections } from "@/hooks/useAllConnections";
import { ConnectionAvatar } from "@/components/shared/ConnectionAvatar";
import { StatusDot } from "@/components/shared/StatusDot";
import { VaultBadge } from "@/components/shared/VaultBadge";
import { pingStatusTone } from "@/utils/statusTone";
import { parseQuickConnect } from "@/services/quickConnect";
import { quickConnectLabel, type QuickConnectRowIntent } from "@/components/omni/quickConnectLabel";
import { launchHost, launchQuickConnect, launchLocalShell } from "@/services/launch";
import { partitionRecentHosts } from "@/utils/recentHosts";
import {
  shellLabel,
  shellIcon,
  localShellNeedsPath,
  type ShellOption,
} from "@/components/layout/newSessionItems";
import { useLocalShells } from "@/hooks/useLocalShells";
import { useHostPingStore } from "@/stores/hostPingStore";
import { useIsMobile } from "@/utils/platform";
import { useAnchoredPopover } from "@/hooks/useAnchoredPopover";
import { useShortcutHint } from "@/stores/shortcutStore";
import { MenuShortcut } from "@/components/shared/ContextMenu";
import { PairAvatars } from "@/components/shared/PairAvatars";
import { reasonTitle } from "@/components/shared/greyed";
import { shortPairList, usePairEntries, usePairSources } from "@/hooks/usePairEntries";
import type { PairEntry } from "@/services/pairEntries";
import { useUIStore } from "@/stores/uiStore";
import { searchMatcher } from "@/utils/search";
import type { Connection } from "@/types";

const MAX_PAIRS = 3;

interface NewSessionPopoverProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}

type Row =
  | { kind: "new-window" }
  | { kind: "quick-connect"; intent: QuickConnectRowIntent }
  | { kind: "host"; connection: Connection }
  | { kind: "sftp-pair"; entry: PairEntry }
  | { kind: "local-shell"; shell: ShellOption | null };

export function NewSessionPopover({ open, anchorRef, onClose }: NewSessionPopoverProps) {
  const popover = useAnchoredPopover(open, onClose, anchorRef);
  if (!popover.mounted) return null;
  return <NewSessionPanel popover={popover} anchorRef={anchorRef} onClose={onClose} />;
}

function NewSessionPanel({ popover, anchorRef, onClose }: {
  popover: ReturnType<typeof useAnchoredPopover>;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  const view = useWindowView();
  const doc = view.document;
  const connections = useAllConnections();
  const shells = useLocalShells();
  // Android sandbox can't spawn a local PTY — hide local-shell launchers there.
  const isMobile = useIsMobile();
  const newWindowHint = useShortcutHint("new-window");

  // One launcher per detected shell; fall back to a single default shell.
  const localShells: (ShellOption | null)[] = useMemo(
    () => (isMobile ? [] : shells.length ? shells : [null]),
    [shells, isMobile],
  );
  const shellNeedsPath = useMemo(() => localShellNeedsPath(shells), [shells]);

  // Position under the anchor button.
  useEffect(() => {
    const r = anchorRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 6, left: Math.max(8, r.left - 280) });
  }, [anchorRef]);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { setSelected(0); }, [query]);

  const { recent, hosts } = useMemo(() => partitionRecentHosts(connections, query), [connections, query]);

  const allPairs = usePairEntries(usePairSources());
  const pairs = useMemo(() => {
    const match = searchMatcher(query);
    return shortPairList(allPairs.filter(({ pair }) => match(pair.name)), MAX_PAIRS);
  }, [allPairs, query]);

  // Local shells live in the dedicated Local section, so drop the redundant
  // local Quick Connect row.
  const quickIntent = useMemo(() => {
    const intent = parseQuickConnect(query);
    return intent && intent.kind !== "local" ? intent : null;
  }, [query]);

  // Flat, ordered list of selectable rows — drives keyboard nav and Enter.
  const rows: Row[] = useMemo(() => {
    const r: Row[] = [];
    if (quickIntent) r.push({ kind: "quick-connect", intent: quickIntent });
    for (const c of recent) r.push({ kind: "host", connection: c });
    for (const entry of pairs) r.push({ kind: "sftp-pair", entry });
    for (const c of hosts) r.push({ kind: "host", connection: c });
    for (const shell of localShells) r.push({ kind: "local-shell", shell });
    if (!isMobile) r.push({ kind: "new-window" });
    return r;
  }, [quickIntent, recent, pairs, hosts, localShells, isMobile]);

  const activate = useCallback((row: Row) => {
    if (row.kind === "quick-connect") {
      if (row.intent.kind === "invalid-port") return;
      launchQuickConnect(row.intent);
    } else if (row.kind === "new-window") void openWorkspaceWindow();
    else if (row.kind === "host") launchHost(row.connection.id);
    else if (row.kind === "sftp-pair") {
      const { pair, hosts } = row.entry;
      if (typeof hosts === "string") return;
      useUIStore.getState().openSftpPair({ pair, hosts });
    }
    else launchLocalShell(row.shell?.path);
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); setSelected((s) => Math.min(s + 1, rows.length - 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setSelected((s) => Math.max(s - 1, 0)); }
      if (e.key === "Enter") { e.preventDefault(); const row = rows[selected]; if (row) activate(row); }
    };
    view.addEventListener("keydown", onKey);
    return () => view.removeEventListener("keydown", onKey);
  }, [rows, selected, activate, onClose]);

  // Map a Row to its flat index for selection highlighting.
  let idx = 0;
  const quickIdx = quickIntent ? idx++ : -1;
  const recentStart = idx; idx += recent.length;
  const pairsStart = idx; idx += pairs.length;
  const hostsStart = idx; idx += hosts.length;
  const localStart = idx; idx += localShells.length;

  const pingStatuses = useHostPingStore((s) => s.statuses);

  const hostRow = (c: Connection, rowIdx: number) => {
    const isSel = selected === rowIdx;
    return (
      <button
        key={`h-${c.id}`}
        data-host-card="true"
        onClick={() => activate({ kind: "host", connection: c })}
        onMouseEnter={() => setSelected(rowIdx)}
        className="w-full flex items-center gap-3 px-3 py-2 text-left transition-colors"
        style={{ background: isSel ? "var(--t-border-hover)" : "transparent" }}
      >
        <div className="relative shrink-0">
          <ConnectionAvatar connection={c} size={26} />
          <StatusDot tone={pingStatusTone(pingStatuses[c.id])} size="sm" halo="var(--t-bg-modal)" corner />
        </div>
        <span className="flex-1 min-w-0 text-sm font-medium truncate"
          style={{ color: isSel ? "var(--t-accent)" : "var(--t-text-primary)" }}>
          {c.name || `${c.username}@${c.host}`}
        </span>
        <VaultBadge vaultId={c.vault_id} />
        <span className="text-xs shrink-0 text-(--t-text-muted)">{c.username}</span>
      </button>
    );
  };

  const pairRow = (entry: PairEntry, rowIdx: number) => {
    const isSel = selected === rowIdx;
    const { pair, hosts, saved } = entry;
    const unavailable = typeof hosts === "string";
    return (
      <button
        key={`p-${pair.id}`}
        aria-disabled={unavailable}
        {...reasonTitle(typeof hosts === "string" && t(`fileTransfer.pairs.${hosts}`))}
        onClick={() => activate({ kind: "sftp-pair", entry })}
        onMouseEnter={() => setSelected(rowIdx)}
        className={`w-full flex items-center gap-3 px-3 py-2 text-left transition-colors ${unavailable ? "cursor-not-allowed opacity-50" : ""}`}
        style={{ background: isSel ? "var(--t-border-hover)" : "transparent" }}
      >
        <PairAvatars hosts={hosts} size={26} />
        <span className="flex-1 min-w-0 text-sm font-medium truncate"
          style={{ color: isSel ? "var(--t-accent)" : "var(--t-text-primary)" }}>
          {pair.name}
        </span>
        {saved && <Icon icon="lucide:bookmark" width={13} className="shrink-0 text-(--t-text-dim)" />}
      </button>
    );
  };

  const shellRow = (shell: ShellOption | null, rowIdx: number) => {
    const isSel = selected === rowIdx;
    const label = shell ? shellLabel(shell.name) : t("layout.newSession.localShellFallback");
    const showPath = !!shell && shellNeedsPath.has(label);
    return (
      <button
        key={shell ? `shell-${shell.path}` : "shell-default"}
        onClick={() => activate({ kind: "local-shell", shell })}
        onMouseEnter={() => setSelected(rowIdx)}
        className="w-full flex items-center gap-3 px-3 py-2 text-left transition-colors"
        style={{ background: isSel ? "var(--t-border-hover)" : "transparent" }}
      >
        <div className="w-6 h-6 rounded-md flex items-center justify-center shrink-0 bg-(--t-bg-toolbar)">
          <Icon icon={shell ? shellIcon(shell.name) : "lucide:square-terminal"} width={13} className="text-(--t-accent)" />
        </div>
        <div className="flex-1 min-w-0">
          <span className="text-sm font-medium" style={{ color: isSel ? "var(--t-accent)" : "var(--t-text-primary)" }}>{label}</span>
          {showPath && <p className="text-xs mt-0.5 font-mono truncate text-(--t-text-dim)">{shell!.path}</p>}
        </div>
      </button>
    );
  };

  const sectionHeader = (label: string, divider: boolean) => (
    <>
      {divider && <div className="border-t border-t-(--t-border) my-1" />}
      <p className="px-3 pt-1 pb-1 text-2xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">{label}</p>
    </>
  );

  const quickLabel = quickIntent && quickConnectLabel(quickIntent, t);

  return createPortal(
    <div
      ref={popover.panelRef}
      className={`fixed z-100 w-[22rem] overflow-hidden surface-glass-solid shadow-xl ${popover.className}`}
      style={{ ...popover.style, top: pos.top, left: pos.left, borderRadius: "var(--r-lg)" }}
    >
      <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-b-(--t-border)">
        <Icon icon="lucide:search" width={15} className="text-(--t-accent) shrink-0" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("layout.newSession.searchPlaceholder")}
          className="flex-1 bg-transparent text-sm outline-hidden text-(--t-text-primary)"
        />
      </div>

      <div className="overflow-y-auto py-1.5" style={{ maxHeight: "360px" }}>
        {quickIntent && quickLabel && (
          <>
            {sectionHeader(t("layout.newSession.sectionQuickConnect"), false)}
            <button
              data-idx={quickIdx}
              onClick={() => activate({ kind: "quick-connect", intent: quickIntent })}
              onMouseEnter={() => setSelected(quickIdx)}
              className="w-full flex items-center gap-3 px-3 py-2 text-left transition-colors"
              style={{ background: selected === quickIdx ? "var(--t-border-hover)" : "transparent" }}
            >
              <div className="w-6 h-6 rounded-md flex items-center justify-center shrink-0 bg-(--t-bg-toolbar)">
                <Icon icon={quickLabel.icon} width={13} className={quickLabel.invalid ? "text-(--t-text-dim)" : "text-(--t-accent)"} />
              </div>
              <div className="flex-1 min-w-0">
                <span className="text-sm font-medium" style={{ color: selected === quickIdx ? "var(--t-accent)" : "var(--t-text-primary)" }}>{quickLabel.title}</span>
                <p className="text-xs mt-0.5 text-(--t-text-dim)">{quickLabel.subtitle}</p>
              </div>
            </button>
          </>
        )}

        {recent.length > 0 && (
          <>
            {sectionHeader(t("layout.newSession.sectionRecent"), !!quickIntent)}
            {recent.map((c, i) => hostRow(c, recentStart + i))}
          </>
        )}

        {pairs.length > 0 && (
          <>
            {sectionHeader(t("fileTransfer.pairs.title"), !!quickIntent || recent.length > 0)}
            {pairs.map((entry, i) => pairRow(entry, pairsStart + i))}
          </>
        )}

        {hosts.length > 0 && (
          <>
            {sectionHeader(t("common.entity.hosts"), !!quickIntent || recent.length > 0 || pairs.length > 0)}
            {hosts.map((c, i) => hostRow(c, hostsStart + i))}
          </>
        )}

        {recent.length === 0 && pairs.length === 0 && hosts.length === 0 && !quickIntent && (
          <p className="px-3 py-5 text-sm text-center text-(--t-text-dim)">
            {query.trim() ? t("layout.newSession.noHostsMatch", { query: query.trim() }) : t("layout.newSession.noHostsYet")}
          </p>
        )}

        {!isMobile && (
          <>
            {sectionHeader(t("layout.newSession.sectionLocal"), !!quickIntent || recent.length > 0 || pairs.length > 0 || hosts.length > 0)}
            {localShells.map((shell, i) => shellRow(shell, localStart + i))}
          </>
        )}
      </div>
      {!isMobile && <button className="flex items-center gap-2 w-full border-t border-(--t-border) px-3 py-2 text-sm text-(--t-text-secondary)"
        style={{ background: selected === rows.length - 1 ? "var(--t-border-hover)" : undefined }}
        onMouseEnter={() => setSelected(rows.length - 1)} onClick={() => activate({ kind: "new-window" })}>
        <Icon icon="lucide:app-window" width={15} /><span className="flex-1 text-left">{t("layout.terminalWindows.newWindow")}</span>
        {newWindowHint && <MenuShortcut>{newWindowHint}</MenuShortcut>}
      </button>}
    </div>,
    doc.body,
  );
}
