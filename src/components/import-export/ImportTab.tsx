import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { tunnelTarget } from "@/utils/tunnelRoute";
import { PasswordManagerImport } from "@/components/password-managers/PasswordManagerImport";
import { openSystemDialog as openDialog } from "@/services/systemDialog";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import LogoSvg from "/logo.svg?react";
import { useDefaultVaultId, resolveVaultIdForSave } from "@/hooks/useWritableVaultIds";
import { isLocked, madeByNewerVoltius } from "@/services/import-export/formats";
import { clientVersion } from "@/services/clientHeaders";
import type { ConnectionExport, ExportBundle, FolderExport, IdentityExport, ImportNotice, ImportOutcome, KeyExport, LockedImport, PortForwardingRuleExport, SnippetExport } from "@/services/import-export/formats";
import { runImport, reloadAll } from "@/services/import-export/registry";
import { findDupes, namedList, newImportCtx, removeReplaced } from "@/services/import-export/context";
import type { Dupes, Replacement, UnresolvedLink } from "@/services/import-export/context";
import { logFailure } from "@/lib/logger";
import { addAnswers, answersTargets } from "@/services/import-export/importedAnswers";
import { loadPublicKeys } from "@/services/publicKeyStore";
import { IMPORTERS, parseImport } from "@/services/import-export/importers";
import { answersStore, useImportStores, useReloadFns, useStoreSlices, useDeleteStores } from "./useStores";
import { ActionBtn, VaultChipSelect, useVaultList } from "./shared";
import { reasonTitle } from "@/components/shared/greyed";
import { SourceChip } from "./SourceChip";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { FileInputArea } from "./FileInputArea";
import { searchMatcher } from "@/utils/search";
import { activeAction, defaultActions, setActions, type ItemAction, type ItemMeta } from "./importActions";
import { useTeamStore } from "@/stores/teamStore";
import { isTeamVaultId } from "@/stores/teamVaultMap";
import { isMobileShell, useIsMobile } from "@/utils/platform";
import { DESKTOP_ICON, PORT_FORWARDING_ICON } from "@/lib/conceptIcons";
import { isDesktopProtocol, hostAndPort } from "@/utils/connectionType";
import { localHostSummary } from "@/utils/localHost";

type RefMeta = { icon: string; title: string; linkedTo?: string };

type ImportStatus =
  | { type: "idle" }
  | { type: "parsing" }
  | { type: "error"; message: string }
  | { type: "needs-password"; locked: LockedImport; unlocking?: boolean; error?: string }
  | { type: "ready";
      bundle: ExportBundle;
      connectionMeta: ItemMeta[];
      keyMeta: ItemMeta[];
      identityMeta: ItemMeta[];
      snippetMeta: ItemMeta[];
      pfRuleMeta: ItemMeta[];
      refMeta: RefMeta[];
      answerNotices: ImportNotice[];
    };

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getFolderPath(eid: string | undefined, folders: FolderExport[]): string {
  if (!eid) return "";
  const folder = folders.find(f => f._eid === eid);
  if (!folder) return "";
  const parent = getFolderPath(folder.parent_folder_eid, folders);
  return parent ? `${parent} / ${folder.name}` : folder.name;
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function ReadOnlySection({ label, rows }: { label: string; rows: { icon: string; title: string; sub: string }[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim) mb-1">{label}</span>
      {rows.map((r, i) => (
        <ItemRow key={i} icon={r.icon} title={r.title} sub={r.sub} readOnly isDupe={false} action="include" onToggle={() => {}} onActionChange={() => {}} />
      ))}
    </div>
  );
}

const NOTICE_ICONS: Record<ImportNotice["kind"], string> = {
  pattern: "lucide:asterisk",
  match: "lucide:git-branch",
  include: "lucide:file-x",
  includeOutside: "lucide:folder-x",
  key: "lucide:key-round",
  proxyCommand: "lucide:terminal-square",
  unreadable: "lucide:file-question-mark",
  logonActions: "lucide:message-circle-question-mark",
  logonActionsHosts: "lucide:copy",
  logonActionsKept: "lucide:message-circle",
  logonActionsTeam: "lucide:users",
};

function DupeControl({ action, answers, canOverwrite = true, onChange }: { action: ItemAction; answers?: boolean; canOverwrite?: boolean; onChange: (a: ItemAction) => void }) {
  const { t } = useTranslation();
  const opts: { key: ItemAction; label: string; activeColor: string; blocked?: string }[] = [
    { key: "skip", label: t("importExport.import.actionSkip"), activeColor: "var(--t-status-error)" },
    ...(answers ? [{ key: "answers" as const, label: t("importExport.import.actionAnswers"), activeColor: "var(--t-status-connected)" }] : []),
    { key: "include", label: t("importExport.import.actionInclude"), activeColor: "var(--t-status-connected)" },
    {
      key: "overwrite", label: t("importExport.import.actionOverwrite"), activeColor: "var(--t-status-warning)",
      blocked: canOverwrite ? undefined : t("importExport.import.overwriteUnclear"),
    },
  ];
  return (
    <div
      className="flex flex-wrap gap-0.5 p-0.5 rounded-lg ml-auto"
      style={{ background: "var(--t-bg-input)", border: "1px solid var(--t-border)" }}
    >
      {opts.map(o => (
        <button
          key={o.key}
          aria-pressed={action === o.key}
          aria-disabled={!!o.blocked || undefined}
          {...reasonTitle(o.blocked)}
          onClick={e => { e.stopPropagation(); if (!o.blocked) onChange(o.key); }}
          className="px-2 py-0.5 rounded-sm text-xs font-medium transition-colors aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
          style={{
            background: action === o.key ? "var(--t-bg-elevated)" : "transparent",
            color: action === o.key ? o.activeColor : "var(--t-text-muted)",
            border: `1px solid ${action === o.key ? "var(--t-border-hover)" : "transparent"}`,
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function ItemRow({ icon, title, sub, folderPath, isDupe, answers, canOverwrite, action, onToggle, onActionChange, readOnly }: {
  icon: string;
  title: string;
  sub: string;
  folderPath?: string;
  isDupe: boolean;
  answers?: boolean;
  canOverwrite?: boolean;
  action: ItemAction;
  onToggle: () => void;
  onActionChange: (a: ItemAction) => void;
  readOnly?: boolean;
}) {
  const toggles = !isDupe && !readOnly;
  const chooses = isDupe && !readOnly;
  return (
    <div
      onClick={toggles ? onToggle : undefined}
      className={`flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-2 rounded-lg transition-opacity select-none ${toggles ? "cursor-pointer" : ""}`}
      style={{
        background: "var(--t-bg-elevated)",
        border: "1px solid var(--t-border)",
        opacity: action === "skip" ? 0.45 : 1,
      }}
    >
      {toggles && <CheckboxBox checked={action !== "skip"} />}
      <Icon icon={icon} width={13} style={{ color: "var(--t-text-dim)", flexShrink: 0 }} />
      {/* The choices go below the name when it would get less than this. */}
      <div className={`flex flex-col flex-1 ${chooses ? "min-w-40" : "min-w-0"}`}>
        <span className="text-sm text-(--t-text-primary) truncate">{title}</span>
        <span className={`text-xs text-(--t-text-dim) ${readOnly ? "wrap-break-word" : "truncate"}`}>
          {folderPath ? `${folderPath} · ${sub}` : sub}
        </span>
      </div>
      {chooses
        ? <DupeControl action={action} answers={answers} canOverwrite={canOverwrite} onChange={onActionChange} />
        : null}
    </div>
  );
}

function GroupHeader({ label, icon, included, total, allSkipped, collapsed, onToggleCollapse, onToggleAll }: {
  label: string; icon: string; included: number; total: number;
  allSkipped: boolean; collapsed: boolean;
  onToggleCollapse: () => void; onToggleAll: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 mb-1">
      <button
        onClick={onToggleCollapse}
        className="flex items-center gap-1.5 transition-opacity hover:opacity-70"
      >
        <Icon icon={collapsed ? "lucide:chevron-right" : "lucide:chevron-down"} width={11} style={{ color: "var(--t-text-dim)" }} />
        <Icon icon={icon} width={12} style={{ color: "var(--t-text-dim)" }} />
        <span className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">{label}</span>
        <span className="text-xs text-(--t-text-muted)">{included}/{total}</span>
      </button>
      {!collapsed && (
        <button
          onClick={onToggleAll}
          className="ml-auto text-xs transition-opacity hover:opacity-70"
          style={{ color: "var(--t-text-dim)" }}
        >
          {allSkipped ? t("importExport.import.selectAll") : t("importExport.import.deselectAll")}
        </button>
      )}
    </div>
  );
}

// StrictMode re-runs mount effects; a reset there would drop an auto-extract already in flight.
function useOnChange<T>(value: T, onChange: () => void) {
  const prev = useRef(value);
  useEffect(() => {
    if (Object.is(prev.current, value)) return;
    prev.current = value;
    onChange();
  });
}

// ─── Main component ───────────────────────────────────────────────────────────

type ImportResult = { text: string; tone: "success" | "warning" | "error" };

const RESULT_TONES = {
  success: { color: "var(--t-status-connected)", background: "rgba(34,197,94,0.1)", border: "rgba(34,197,94,0.2)", icon: "lucide:circle-check-big" },
  warning: { color: "var(--t-status-warning)", background: "color-mix(in srgb, var(--t-status-warning) 12%, transparent)", border: "color-mix(in srgb, var(--t-status-warning) 25%, transparent)", icon: "lucide:triangle-alert" },
  error: { color: "var(--t-status-error)", background: "rgba(239,68,68,0.12)", border: "rgba(239,68,68,0.25)", icon: "lucide:circle-alert" },
} as const;

function WarningNote({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex items-start gap-2 px-3 py-2 rounded-lg text-xs ${className}`}
      style={{ color: "var(--t-status-warning)", background: "color-mix(in srgb, var(--t-status-warning) 12%, transparent)", border: "1px solid color-mix(in srgb, var(--t-status-warning) 30%, transparent)" }}>
      <Icon icon="lucide:triangle-alert" width={13} className="mt-0.5 shrink-0" />
      {children}
    </div>
  );
}

function ResultBanner({ result }: { result: ImportResult | null }) {
  if (!result) return null;
  const tone = RESULT_TONES[result.tone];
  return (
    <div className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm"
      style={{ background: tone.background, color: tone.color, border: `1px solid ${tone.border}` }}
    >
      <Icon icon={tone.icon} width={14} className="shrink-0" />
      {result.text}
    </div>
  );
}

export function ImportTab({ defaultSource, autoTrigger }: { defaultSource?: string; autoTrigger?: boolean }) {
  const { t } = useTranslation();
  const storeSlices = useStoreSlices();
  const [publicKeys, setPublicKeys] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let cancelled = false;
    void loadPublicKeys(storeSlices.keys.filter(k => !k.deleted_at)).then(m => { if (!cancelled) setPublicKeys(m); });
    return () => { cancelled = true; };
  }, [storeSlices.keys]);
  const existingItems = useMemo(() => ({
    existingConnections: storeSlices.connections,
    existingKeys: storeSlices.keys,
    existingPublicKeys: publicKeys,
    existingIdentities: storeSlices.identities,
    existingSnippets: storeSlices.snippets,
    existingPfRules: storeSlices.pfRules,
  }), [storeSlices.connections, storeSlices.keys, publicKeys, storeSlices.identities, storeSlices.snippets, storeSlices.pfRules]);
  const importStores = useImportStores();
  const reloaders = useReloadFns();
  const deletes = useDeleteStores();
  const defaultVaultId = useDefaultVaultId();

  const [step, setStep] = useState<1 | 2>(1);
  const [itemAction, setItemAction] = useState<Map<string, ItemAction>>(new Map());
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedSource, setSelectedSource] = useState(
    defaultSource && IMPORTERS.find(i => i.key === defaultSource) ? defaultSource : IMPORTERS[0].key
  );
  const didAutoTrigger = useRef(false);
  const parseSeq = useRef(0);
  const [parsed, setParsed] = useState<ExportBundle | null>(null);
  const [targetVaultIds, setTargetVaultIds] = useState<string[]>([defaultVaultId]);
  const [text, setText] = useState("");
  const fileName = useRef<string | undefined>(undefined);
  const [addTag, setAddTag] = useState("");
  const [status, setStatus] = useState<ImportStatus>({ type: "idle" });
  const [decryptPassword, setDecryptPassword] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => { void clientVersion().then(setAppVersion); }, []);

  const writableVaults = useVaultList(true);
  const teams = useTeamStore((s) => s.teams);
  const isMobile = useIsMobile();
  const [pmMode, setPmMode] = useState(false);
  const touched = useRef(new Set<string>());
  const teamTargets = useMemo(
    () => targetVaultIds.map(resolveVaultIdForSave).filter(isTeamVaultId).map((id) => teams.find((t) => t.id === id)?.name ?? id),
    [targetVaultIds, teams],
  );
  const source = IMPORTERS.find(i => i.key === selectedSource)!;
  const hintKey = (isMobile && source.mobileHintKey) || source.hintKey;

  const applyBundle = useCallback((bundle: ExportBundle) => {
    const vaultDupes = targetVaultIds.map(vId => findDupes(existingItems, resolveVaultIdForSave(vId)));
    const metaOf = <T,>(items: T[], match: (d: Dupes, item: T) => string | undefined) =>
      items.map(item => ({ isDupe: vaultDupes.every(d => match(d, item) !== undefined) }));
    const targets = vaultDupes.map(d => answersTargets(bundle.connections, d));
    const connectionMeta = bundle.connections.map((c): ItemMeta => {
      const answers = targets.some(m => "host" in (m.get(c) ?? {}));
      // In a vault that doesn't have the host yet, adding the answers imports it.
      return { isDupe: answers || vaultDupes.every(d => d.hasConnection(c)), answers, canOverwrite: vaultDupes.every(d => !d.hasConnection(c) || d.connection(c) !== undefined) };
    });
    const answerNotices = targetVaultIds.flatMap((id, v) => bundle.connections.flatMap((c): ImportNotice[] => {
      const target = targets[v].get(c);
      const keepsSecretsOut = c._match_address && c.login_secrets && isTeamVaultId(resolveVaultIdForSave(id));
      const kind = target && "notice" in target ? target.notice : keepsSecretsOut ? "logonActionsTeam" : undefined;
      if (!kind) return [];
      const session = [getFolderPath(c._folder_eid, bundle.folders), c.name || c.host || c.serial_port].filter(Boolean).join(" / ");
      const vault = targetVaultIds.length > 1 ? writableVaults.find(w => w.id === id)?.name : undefined;
      return [{ kind, text: vault ? `${session} (${vault})` : session }];
    }));
    const keyMeta = metaOf(bundle.keys, (d, k) => d.key(k));
    const identityMeta = metaOf(bundle.identities, (d, i) => d.identity(i));
    const snippetMeta = metaOf(bundle.snippets, (d, s) => d.snippet(s));
    const pfRuleMeta = metaOf(bundle.portForwardingRules, (d, r) => d.pfRule(r));
    const linkedName = (match: (d: Dupes) => string | undefined, existing: { id: string; name?: string }[]) => {
      const ids = vaultDupes.map(match);
      return ids.every(Boolean) ? existing.find(e => e.id === ids[0])?.name ?? "" : undefined;
    };
    const refMeta: RefMeta[] = [
      ...(bundle.keyRefs ?? []).map(r => ({
        icon: "lucide:key", title: r.name || t("importExport.import.unnamedKey"),
        linkedTo: linkedName(d => d.keyRef(r), existingItems.existingKeys),
      })),
      ...(bundle.identityRefs ?? []).map(r => ({
        icon: "lucide:user", title: r.name,
        linkedTo: linkedName(d => d.identity(r), existingItems.existingIdentities),
      })),
    ];

    const handChosen = touched.current;
    setItemAction((prev) => defaultActions(
      { connections: connectionMeta, keys: keyMeta, identities: identityMeta, snippets: snippetMeta, pfRules: pfRuleMeta },
      teamTargets.length > 0, prev, handChosen,
    ));

    setStatus({ type: "ready", bundle, connectionMeta, keyMeta, identityMeta, snippetMeta, pfRuleMeta, refMeta, answerNotices });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingItems, targetVaultIds]);

  useEffect(() => { if (parsed) applyBundle(parsed); }, [parsed, applyBundle]);

  const adopt = useCallback((bundle: ExportBundle | null) => {
    touched.current = new Set();
    setParsed(bundle);
  }, []);

  const load = useCallback(async (outcome: () => ImportOutcome | Promise<ImportOutcome>) => {
    const seq = ++parseSeq.current;
    adopt(null);
    setStatus({ type: "parsing" });
    try {
      const result = await outcome();
      if (seq !== parseSeq.current) return;
      if (isLocked(result)) {
        setDecryptPassword("");
        setStatus({ type: "needs-password", locked: result });
      } else {
        adopt(result);
      }
    } catch (err) {
      if (seq === parseSeq.current) setStatus({ type: "error", message: String(err) });
    }
  }, [adopt]);

  const reset = useCallback(() => {
    parseSeq.current++;
    adopt(null);
    setStatus({ type: "idle" });
  }, [adopt]);

  useOnChange(text, () => {
    const trimmed = text.trim();
    if (trimmed) void load(() => parseImport(trimmed, fileName.current));
    else reset();
  });

  useOnChange(selectedSource, () => {
    reset();
    setText("");
    setImportResult(null);
  });

  useEffect(() => {
    if (autoTrigger && source.autoExtract && !isMobileShell() && !didAutoTrigger.current) {
      didAutoTrigger.current = true;
      void handleAutoExtract();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (autoTrigger && status.type === "ready" && step === 1 && writableVaults.length <= 1) {
      setSearch("");
      setStep(2);
    }
  }, [autoTrigger, status.type, step, writableVaults.length]);

  const extract = useCallback(async (run: () => Promise<ImportOutcome>) => {
    setExtracting(true);
    setImportResult(null);
    await load(run);
    setExtracting(false);
  }, [load]);

  const handleAutoExtract = useCallback(async () => {
    const auto = source.autoExtract;
    if (auto) await extract(auto);
  }, [source, extract]);

  const handlePickFolder = useCallback(async () => {
    const fromFolder = source.extractFromFolder;
    if (!fromFolder) return;
    const dir = await openDialog({ directory: true });
    if (typeof dir === "string") await extract(() => fromFolder(dir));
  }, [source, extract]);

  const handleDecrypt = useCallback(async () => {
    if (!decryptPassword || status.type !== "needs-password") return;
    const { locked } = status;
    setStatus({ type: "needs-password", locked, unlocking: true });
    try {
      adopt(await locked.unlock(decryptPassword));
    } catch (err) {
      setStatus({ type: "needs-password", locked, error: String(err) });
    }
  }, [decryptPassword, status, adopt]);

  // ── Action helpers ──────────────────────────────────────────────────────────

  const getAction = (key: string): ItemAction => itemAction.get(key) ?? "include";
  const applyAction = (keys: string[], action: ItemAction) =>
    setItemAction(prev => setActions(prev, keys, action, touched.current));
  const setAction = (key: string, action: ItemAction) => applyAction([key], action);
  const toggleItem = (key: string) =>
    setAction(key, getAction(key) === "skip" ? "include" : "skip");

  const unskip = (keys: string[]) => {
    const metas = status.type === "ready" ? status.connectionMeta : [];
    const withAnswers = new Set(metas.flatMap((m, i) => activeAction(m) === "answers" ? [`connections:${i}`] : []));
    applyAction(keys.filter(k => !withAnswers.has(k)), "include");
    applyAction(keys.filter(k => withAnswers.has(k)), "answers");
  };

  const isGroupAllSkipped = (type: string, len: number) =>
    len > 0 && Array.from({ length: len }, (_, i) => getAction(`${type}:${i}`) === "skip").every(Boolean);

  const toggleGroup = (type: string, len: number) => {
    const allSkipped = isGroupAllSkipped(type, len);
    const keys = Array.from({ length: len }, (_, i) => `${type}:${i}`);
    if (allSkipped) unskip(keys);
    else applyAction(keys, "skip");
  };

  const toggleCollapse = (type: string) =>
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type); else next.add(type);
      return next;
    });

  const countIncluded = (type: string, len: number) =>
    Array.from({ length: len }, (_, i) => getAction(`${type}:${i}`) !== "skip").filter(Boolean).length;

  // ── Import ──────────────────────────────────────────────────────────────────

  const handleImport = async () => {
    if (status.type !== "ready") return;
    setImporting(true);
    setImportResult(null);
    let imported = 0; let errors = 0;
    const unresolved: UnresolvedLink[] = [];
    let keptOriginals = 0;
    try {
      for (const vaultTargetId of targetVaultIds) {
        const vault_id = resolveVaultIdForSave(vaultTargetId);

        // Each bundle item with its chosen action. Originals to replace are matched
        // here, before the import adds their copies.
        const dupes = findDupes(existingItems, vault_id);
        const entries = <T extends object,>(type: string, items: T[], match: (item: T) => string | undefined, remove: (id: string) => Promise<void>) =>
          items.map((item, i) => ({ item, action: getAction(`${type}:${i}`), originalId: () => match(item), remove }));
        const planned = [
          ...entries("connections", status.bundle.connections, dupes.connection, deletes.deleteConnection)
            .map((e) => e.action === "answers" && !dupes.hasConnection(e.item) ? { ...e, action: "include" as const } : e),
          ...entries("keys", status.bundle.keys, dupes.key, deletes.deleteKey),
          ...entries("identities", status.bundle.identities, dupes.identity, deletes.deleteIdentity),
          ...entries("snippets", status.bundle.snippets, dupes.snippet, deletes.deleteSnippet),
          ...entries("pfRules", status.bundle.portForwardingRules, dupes.pfRule, deletes.deleteRule),
        ];
        const replacements: Replacement[] = planned.flatMap(({ item, action, originalId, remove }) => {
          const id = action === "overwrite" ? originalId() : undefined;
          return id ? [{ item, originalId: id, remove }] : [];
        });

        const ctx = newImportCtx({
          vault_id,
          tag: addTag.trim(),
          skipDupes: false,
          skipped: new Set(planned.filter((e) => e.action === "skip" || e.action === "answers").map((e) => e.item)),
          ...existingItems,
          existingFolders: [...storeSlices.folders, ...storeSlices.snippetFolders],
          stores: importStores,
        });
        const answers = answersTargets(status.bundle.connections, dupes);
        const result = await runImport(status.bundle, ctx);
        imported += result.imported;
        errors += result.errors;
        unresolved.push(...ctx.unresolved);

        // An original goes only once its copy is in with every link: otherwise it stays.
        const { failed, kept } = await removeReplaced(replacements, ctx.saved);
        errors += failed;
        keptOriginals += kept;

        for (const [i, session] of status.bundle.connections.entries()) {
          const target = getAction(`connections:${i}`) === "answers" ? answers.get(session) : undefined;
          if (!target || !("host" in target)) continue;
          try {
            await addAnswers(target.host.id, session, answersStore);
            imported++;
          } catch (e) {
            logFailure("add imported answers")(e);
            errors++;
          }
        }
      }
      await reloadAll(reloaders);
      const vaultNote = targetVaultIds.length > 1 ? t("importExport.import.resultVaultNote", { count: targetVaultIds.length }) : "";
      const summary = errors > 0
        ? t("importExport.import.resultImportedWithErrors", { count: imported, vaultNote, errors })
        : t("importExport.import.resultImportedSuccess", { count: imported, vaultNote });
      const lost = unresolved.length > 0
        ? ` ${t("importExport.import.resultUnresolvedLinks", { count: unresolved.length, items: namedList([...new Set(unresolved.map((u) => u.item).filter(Boolean))]) })}`
        : "";
      const kept = keptOriginals > 0 ? ` ${t("importExport.import.resultOriginalsKept", { count: keptOriginals })}` : "";
      setImportResult({ text: summary + lost + kept, tone: errors > 0 ? "error" : lost || kept ? "warning" : "success" });
      setText("");
      setStep(1);
    } catch (err) {
      setImportResult({ text: t("importExport.import.resultError", { error: String(err) }), tone: "error" });
    } finally {
      setImporting(false);
    }
  };

  // ── Step 2: review ──────────────────────────────────────────────────────────

  if (step === 2 && status.type === "ready") {
    const { bundle, connectionMeta, keyMeta, identityMeta, snippetMeta, pfRuleMeta, refMeta, answerNotices } = status;
    const match = searchMatcher(search);
    const matches = (strs: (string | undefined)[]) => match(...strs);

    const totalDupes = [...connectionMeta, ...keyMeta, ...identityMeta, ...snippetMeta, ...pfRuleMeta].filter(m => m.isDupe).length;
    const allDupesSkipped = totalDupes > 0 && [
      ...connectionMeta.map((m, i) => !m.isDupe || getAction(`connections:${i}`) === "skip"),
      ...keyMeta.map((m, i) => !m.isDupe || getAction(`keys:${i}`) === "skip"),
      ...identityMeta.map((m, i) => !m.isDupe || getAction(`identities:${i}`) === "skip"),
      ...snippetMeta.map((m, i) => !m.isDupe || getAction(`snippets:${i}`) === "skip"),
      ...pfRuleMeta.map((m, i) => !m.isDupe || getAction(`pfRules:${i}`) === "skip"),
    ].every(Boolean);

    const toggleAllDupes = () => {
      const keys: string[] = [];
      const collect = (meta: ItemMeta[], type: string) =>
        meta.forEach((m, i) => { if (m.isDupe) keys.push(`${type}:${i}`); });
      collect(connectionMeta, "connections");
      collect(keyMeta, "keys");
      collect(identityMeta, "identities");
      collect(snippetMeta, "snippets");
      collect(pfRuleMeta, "pfRules");
      if (allDupesSkipped) unskip(keys);
      else applyAction(keys, "skip");
    };

    const totalToImport = (
      countIncluded("connections", bundle.connections.length) +
      countIncluded("keys", bundle.keys.length) +
      countIncluded("identities", bundle.identities.length) +
      countIncluded("snippets", bundle.snippets.length) +
      countIncluded("pfRules", bundle.portForwardingRules.length)
    ) * targetVaultIds.length;

    const groups: { type: string; label: string; icon: string; meta: ItemMeta[]; rows: React.ReactNode[] }[] = [
      {
        type: "connections", label: t("importExport.import.groupConnections"), icon: "lucide:server",
        meta: connectionMeta,
        rows: bundle.connections.map((c: ConnectionExport, i: number) => {
          const fp = getFolderPath(c._folder_eid, bundle.folders);
          if (!matches([c.name, c.host, c.username, c.serial_port, c.local?.shell, c.local?.cwd, c.local?.startup_command, ...(c.env_vars?.flatMap((e) => [e.key, e.value]) ?? []), fp])) return null;
          const serial = c.connection_type === "serial";
          const local = c.connection_type === "local";
          const address = serial ? c.serial_port ?? ""
            : local ? (localHostSummary(c.local) ?? t("connections.form.protocolLocal"))
            : hostAndPort(c);
          const localDetails = local ? [
            c.local?.shell?.trim() && `${t("connections.form.localShell")}: ${c.local.shell.trim()}`,
            c.local?.cwd?.trim() && `${t("connections.form.localCwd")}: ${c.local.cwd.trim()}`,
            c.local?.startup_command?.trim() && `${t("connections.form.localStartupCommand")}: ${c.local.startup_command.trim()}`,
            c.env_vars?.length ? `${t("connections.common.environmentVariables")}: ${c.env_vars.map((e) => `${e.key}=${e.value}`).join(", ")}` : "",
          ].filter(Boolean).join(" · ") : "";
          return (
            <ItemRow key={i} icon={isDesktopProtocol(c) ? DESKTOP_ICON : local ? "lucide:terminal" : "lucide:server"}
              title={c.name || address}
              sub={serial ? address : local ? (localDetails || address) : [
                address,
                c.rdp?.domain && c.username ? `${c.rdp.domain}\\${c.username}` : c.username,
                ...(c.jump_hosts?.length ? [t("importExport.import.viaJump", {
                  hosts: c.jump_hosts.map((j) => bundle.connections.find((x) => x._eid === j._connection_eid)?.name ?? j.host).join(", "),
                })] : []),
              ].filter(Boolean).join(" · ")}
              folderPath={fp || undefined}
              isDupe={connectionMeta[i].isDupe}
              answers={connectionMeta[i].answers}
              canOverwrite={connectionMeta[i].canOverwrite}
              action={getAction(`connections:${i}`)}
              onToggle={() => toggleItem(`connections:${i}`)}
              onActionChange={a => setAction(`connections:${i}`, a)}
            />
          );
        }),
      },
      {
        type: "keys", label: t("importExport.import.groupKeys"), icon: "lucide:key",
        meta: keyMeta,
        rows: bundle.keys.map((k: KeyExport, i: number) => {
          const fp = getFolderPath(k._folder_eid, bundle.folders);
          if (!matches([k.name, k.key_type, fp])) return null;
          return (
            <ItemRow key={i} icon="lucide:key"
              title={k.name ?? t("importExport.import.unnamedKey")}
              sub={k.key_type ?? t("importExport.import.sshKeyFallback")}
              folderPath={fp || undefined}
              isDupe={keyMeta[i].isDupe}
              action={getAction(`keys:${i}`)}
              onToggle={() => toggleItem(`keys:${i}`)}
              onActionChange={a => setAction(`keys:${i}`, a)}
            />
          );
        }),
      },
      {
        type: "identities", label: t("importExport.import.groupIdentities"), icon: "lucide:user",
        meta: identityMeta,
        rows: bundle.identities.map((id: IdentityExport, i: number) => {
          const fp = getFolderPath(id._folder_eid, bundle.folders);
          if (!matches([id.name, id.username, fp])) return null;
          return (
            <ItemRow key={i} icon="lucide:user"
              title={id.name ?? id.username}
              sub={id.username}
              folderPath={fp || undefined}
              isDupe={identityMeta[i].isDupe}
              action={getAction(`identities:${i}`)}
              onToggle={() => toggleItem(`identities:${i}`)}
              onActionChange={a => setAction(`identities:${i}`, a)}
            />
          );
        }),
      },
      {
        type: "snippets", label: t("common.entity.snippets"), icon: "lucide:terminal",
        meta: snippetMeta,
        rows: bundle.snippets.map((s: SnippetExport, i: number) => {
          if (!matches([s.name])) return null;
          return (
            <ItemRow key={i} icon="lucide:terminal"
              title={s.name} sub={t("common.entity.snippet")}
              isDupe={snippetMeta[i].isDupe}
              action={getAction(`snippets:${i}`)}
              onToggle={() => toggleItem(`snippets:${i}`)}
              onActionChange={a => setAction(`snippets:${i}`, a)}
            />
          );
        }),
      },
      {
        type: "pfRules", label: t("importExport.import.groupPortForwarding"), icon: PORT_FORWARDING_ICON,
        meta: pfRuleMeta,
        rows: bundle.portForwardingRules.map((r: PortForwardingRuleExport, i: number) => {
          if (!matches([r.name, r.remote_host])) return null;
          return (
            <ItemRow key={i} icon={PORT_FORWARDING_ICON}
              title={r.name}
              sub={r.tunnel_type === "dynamic"
                ? t("portForwarding.activeTunnels.socksPortLabel", { port: r.local_port })
                : `${r.local_port} → ${tunnelTarget(r.remote_host, r.remote_port)}`}
              isDupe={pfRuleMeta[i].isDupe}
              action={getAction(`pfRules:${i}`)}
              onToggle={() => toggleItem(`pfRules:${i}`)}
              onActionChange={a => setAction(`pfRules:${i}`, a)}
            />
          );
        }),
      },
    ];

    return (
      <div className="flex flex-col gap-4 h-full">
        {/* Header */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => { setStep(1); setStatus({ type: "idle" }); }}
            className="flex items-center gap-1 text-xs transition-opacity hover:opacity-70"
            style={{ color: "var(--t-text-dim)" }}
          >
            <Icon icon="lucide:arrow-left" width={13} />
            {t("importExport.import.back")}
          </button>
          <span className="text-sm font-semibold text-(--t-text-bright) ml-1">{t("importExport.import.reviewImportTitle")}</span>
          {totalDupes > 0 && (
            <button
              onClick={toggleAllDupes}
              className="ml-auto text-xs px-2 py-0.5 rounded-sm transition-opacity hover:opacity-70"
              style={{ color: "var(--t-text-dim)", border: "1px solid var(--t-border)" }}
            >
              {allDupesSkipped ? t("importExport.import.reIncludeDuplicates") : t("importExport.import.skipAllDuplicates")}
            </button>
          )}
        </div>

        {/* Search */}
        <div className="relative">
          <Icon icon="lucide:search" width={13} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: "var(--t-text-dim)" }} />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t("importExport.import.filterItemsPlaceholder")}
            className="w-full pl-8 pr-3 py-1.5 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border-hover) text-(--t-text-primary)"
            style={{ fontSize: 13 }}
          />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 transition-opacity hover:opacity-70">
              <Icon icon="lucide:x" width={12} style={{ color: "var(--t-text-dim)" }} />
            </button>
          )}
        </div>

        {/* Item list */}
        <div className="flex-1 overflow-y-auto min-h-0 flex flex-col gap-4 pr-0.5">
          {madeByNewerVoltius(bundle, appVersion) && <WarningNote>{t("importExport.import.newerBackup")}</WarningNote>}
          {groups.map(g => {
            const visibleRows = g.rows.filter(Boolean);
            if (g.meta.length === 0 || visibleRows.length === 0) return null;
            const isCollapsed = collapsed.has(g.type);
            return (
              <div key={g.type}>
                {g.type === "keys" && teamTargets.map((team) => (
                  <WarningNote key={team} className="mb-2">{t("importExport.import.teamKeysWarning", { team })}</WarningNote>
                ))}
                <GroupHeader
                  label={g.label} icon={g.icon}
                  included={countIncluded(g.type, g.meta.length)}
                  total={g.meta.length}
                  allSkipped={isGroupAllSkipped(g.type, g.meta.length)}
                  collapsed={isCollapsed}
                  onToggleCollapse={() => toggleCollapse(g.type)}
                  onToggleAll={() => toggleGroup(g.type, g.meta.length)}
                />
                {!isCollapsed && (
                  <div className="flex flex-col gap-1">{visibleRows}</div>
                )}
              </div>
            );
          })}
          <ReadOnlySection label={t("importExport.import.groupLinkedCredentials")} rows={refMeta.map((r) => ({
            icon: r.icon, title: r.title,
            sub: r.linkedTo === undefined ? t("importExport.import.linkedNotFound") : t("importExport.import.linkedTo", { name: r.linkedTo || r.title }),
          }))} />
          <ReadOnlySection label={t("importExport.import.groupNotImported")} rows={[...(bundle.notices ?? []), ...answerNotices].map((n) => ({
            icon: NOTICE_ICONS[n.kind], title: n.text, sub: t(n.kind === "logonActionsTeam" ? "connections.loginScripts.secretTeam" : `importExport.import.notice.${n.kind}`),
          }))} />
        </div>

        <ResultBanner result={importResult} />

        <div className="flex flex-col gap-2 pt-3 border-t border-(--t-border)">
          {showAdvanced && (
            <label className="flex items-center gap-2">
              <span className="text-xs text-(--t-text-dim)">{t("importExport.import.tagLabel")}</span>
              <input value={addTag} onChange={e => setAddTag(e.target.value)} placeholder={t("importExport.import.tagPlaceholder")}
                className="px-2 py-0.5 rounded-sm text-xs outline-hidden bg-(--t-bg-input) border border-(--t-border-hover) text-(--t-text-primary)"
                style={{ width: 100 }}
              />
            </label>
          )}
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowAdvanced(p => !p)}
              className="flex items-center gap-1 text-xs transition-opacity hover:opacity-70"
              style={{ color: "var(--t-text-dim)" }}
            >
              <Icon icon={showAdvanced ? "lucide:chevron-down" : "lucide:chevron-right"} width={11} />
              {t("importExport.import.advanced")}
            </button>
            <div className="ml-auto">
              <ActionBtn
                icon={importing ? "lucide:loader" : "lucide:download"}
                label={importing
                  ? t("importExport.import.importing")
                  : totalToImport > 0
                    ? (targetVaultIds.length > 1
                        ? t("importExport.import.importButtonMultiVault", { count: totalToImport, vaultCount: targetVaultIds.length })
                        : t("importExport.import.importButton", { count: totalToImport }))
                    : t("importExport.import.nothingSelected")}
                onClick={handleImport}
                primary
                disabled={totalToImport === 0 || importing}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── Step 1: input ───────────────────────────────────────────────────────────

  const totalFound = status.type === "ready"
    ? status.bundle.connections.length + status.bundle.keys.length + status.bundle.identities.length
      + status.bundle.snippets.length + status.bundle.portForwardingRules.length
    : 0;

  return (
    <div className="flex flex-col gap-4 h-full">
      <div className="flex flex-col gap-2">
        <p className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">{t("importExport.import.importFrom")}</p>
        <div data-chip-group className="flex flex-wrap gap-1.5">
          {IMPORTERS.map(importer => (
            <SourceChip
              key={importer.key}
              active={!pmMode && selectedSource === importer.key}
              onClick={() => { setPmMode(false); setSelectedSource(importer.key); }}
            >
              {importer.key === "voltius"
                ? <LogoSvg style={{ height: 14, width: "auto" }} />
                : <Icon icon={importer.icon} width={14} />}
              {importer.label}
            </SourceChip>
          ))}
          {/* Selectable on phones too, so the reason it can't run there is shown. */}
          <SourceChip active={pmMode} dimmed={isMobile} onClick={() => setPmMode(true)}>
            <Icon icon="lucide:key-square" width={14} />
            {t("importExport.passwordManagers.chip")}
          </SourceChip>
        </div>
        {hintKey && !pmMode && (
          <p className="text-xs text-(--t-text-dim) flex items-center gap-1.5 mt-0.5">
            <Icon icon="lucide:info" width={11} />
            {t(hintKey)}
          </p>
        )}
      </div>

      {writableVaults.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">{t("importExport.import.importInto")}</p>
          <VaultChipSelect selectedIds={targetVaultIds} onChange={setTargetVaultIds} writableOnly />
        </div>
      )}

      {pmMode && (isMobile
        ? <p className="text-sm text-(--t-text-dim)">{t("importExport.passwordManagers.desktopOnly")}</p>
        : <PasswordManagerImport vaultIds={targetVaultIds.map(resolveVaultIdForSave)} />)}

      {!pmMode && (<>
      {source.autoExtract && !isMobile && !text.trim() && status.type !== "ready" && (
        <div
          className="flex flex-col gap-3 p-4 rounded-xl"
          style={{ background: "color-mix(in srgb, var(--t-accent) 8%, var(--t-bg-elevated))", border: "1px solid color-mix(in srgb, var(--t-accent) 30%, transparent)" }}
        >
          <div className="flex items-start gap-3">
            <div
              className="flex items-center justify-center w-9 h-9 rounded-lg shrink-0"
              style={{ background: "color-mix(in srgb, var(--t-accent) 15%, transparent)" }}
            >
              <Icon icon="lucide:database" width={18} style={{ color: "var(--t-accent)" }} />
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold" style={{ color: "var(--t-text-bright)" }}>
                {t("importExport.import.autoExtractTitle", { label: source.label })}
              </span>
              <span className="text-xs" style={{ color: "var(--t-text-dim)" }}>
                {t("importExport.import.autoExtractDescription", { label: source.label })}
              </span>
            </div>
          </div>
          <button
            onClick={handleAutoExtract}
            disabled={extracting}
            className="flex items-center justify-center gap-2 w-full py-2 rounded-lg text-sm font-semibold transition-opacity hover:opacity-80 disabled:opacity-50"
            style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
          >
            <Icon icon={extracting ? "lucide:loader-circle" : "lucide:download"} width={14} className={extracting ? "animate-spin" : ""} />
            {extracting ? t("importExport.import.extracting") : t("importExport.import.extractFrom", { label: source.label })}
          </button>
          {source.extractFromFolder && (
            <button
              onClick={handlePickFolder}
              disabled={extracting}
              className="self-center text-xs transition-opacity hover:opacity-70 disabled:opacity-50"
              style={{ color: "var(--t-text-dim)" }}
            >
              {t("importExport.import.chooseConfigFolder", { label: source.label })}
            </button>
          )}
        </div>
      )}

      {source.autoExtract && !isMobile && selectedSource !== "termius" && !text.trim() && status.type !== "ready" && (
        <div className="flex items-center gap-3">
          <div className="flex-1 h-px" style={{ background: "var(--t-border)" }} />
          <span className="text-xs font-medium" style={{ color: "var(--t-text-dim)" }}>{t("importExport.import.orImportFromFile")}</span>
          <div className="flex-1 h-px" style={{ background: "var(--t-border)" }} />
        </div>
      )}

      {selectedSource !== "termius" && (
        <FileInputArea
          text={text}
          onChange={(next, name) => { fileName.current = name; setText(next); }}
          placeholder={t(source.placeholderKey)}
          fileAccept={source.fileAccept}
          openLabel={t("importExport.import.openFileLabel", { sub: t(source.subKey) })}
          hasError={status.type === "error"}
          onClear={() => { setStatus({ type: "idle" }); setImportResult(null); }}
        />
      )}

      {status.type === "error" && (
        <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg text-sm" style={{ background: "rgba(239,68,68,0.12)", color: "var(--t-status-error)", border: "1px solid rgba(239,68,68,0.25)" }}>
          <Icon icon="lucide:circle-alert" width={15} className="mt-0.5 shrink-0" />
          {status.message}
        </div>
      )}

      {status.type === "needs-password" && (
        <div className="flex flex-col gap-3 p-3 rounded-lg bg-(--t-bg-elevated) border border-(--t-border)">
          <div className="flex items-center gap-2 text-sm" style={{ color: "var(--t-text-primary)" }}>
            <Icon icon="lucide:lock" width={14} style={{ color: "var(--t-accent)" }} />
            {t(status.locked.kind === "securecrt" ? "importExport.import.configPassphraseTitle" : "importExport.import.encryptedBackupTitle")}
          </div>
          <div className="flex gap-2">
            <input
              type="password"
              value={decryptPassword}
              onChange={e => setDecryptPassword(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") void handleDecrypt(); }}
              placeholder={t("importExport.passwordPlaceholder")}
              autoFocus
              className="flex-1 px-2.5 py-1.5 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border-hover) text-(--t-text-primary)"
            />
            <ActionBtn icon="lucide:lock-open" label={t("importExport.import.unlock")} onClick={handleDecrypt} primary disabled={!decryptPassword || status.unlocking} />
          </div>
          {status.error && <p className="text-xs" style={{ color: "var(--t-status-error)" }}>{status.error}</p>}
          {status.locked.withoutSecrets && (
            <button
              onClick={() => { const { locked } = status; if (locked.withoutSecrets) adopt(locked.withoutSecrets()); }}
              className="self-start text-xs transition-opacity hover:opacity-70"
              style={{ color: "var(--t-text-dim)" }}
            >
              {t("importExport.import.skipPasswords")}
            </button>
          )}
        </div>
      )}

      <ResultBanner result={importResult} />

      {status.type === "ready" && (
        <div className="mt-auto pt-3 border-t border-(--t-border)">
          <ActionBtn
            icon="lucide:arrow-right"
            label={t("importExport.import.reviewItems", { count: totalFound })}
            onClick={() => { setSearch(""); setStep(2); }}
            primary
          />
        </div>
      )}
      </>)}
    </div>
  );
}
