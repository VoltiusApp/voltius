import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { formInputClass, formInputStyle } from "@/components/shared/Panel";
import { pmList, pmRead, pmStatus, pmUnlock, PM_MANAGERS, type PmItem, type PmManager, type PmState } from "@/services/passwordManagers/api";
import { eidOf, isSshCandidate, toBundle, type LinkedKind, type PickedEntry } from "@/services/passwordManagers/mapping";
import { hashFields, type PmLink } from "@/services/passwordManagers/links";
import { addLinks, loadLinkDoc } from "@/services/passwordManagers/check";
import { importIntoVault } from "@/services/import-export/storeAccess";
import { teamIdOfVault } from "@/services/secretRouting";

const NAMES: Record<PmManager, string> = { onepassword: "1Password", bitwarden: "Bitwarden" };
const CLI: Record<PmManager, string> = { onepassword: "op", bitwarden: "bw" };
const SIGN_IN: Record<PmManager, string> = { onepassword: "op signin", bitwarden: "bw login" };

type Phase = { kind: "loading" } | { kind: "state"; state: PmState } | { kind: "ready" } | { kind: "error"; message: string };

const k = (key: string) => `importExport.passwordManagers.${key}`;

/** Desktop only: picks entries from a password manager's CLI and imports them once. */
export function PasswordManagerImport({ vaultId, onImported }: { vaultId: string; onImported?: () => void }) {
  const { t } = useTranslation();
  const [manager, setManager] = useState<PmManager>("onepassword");
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [items, setItems] = useState<PmItem[]>([]);
  const [linked, setLinked] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const load = useCallback(async (m: PmManager) => {
    setPhase({ kind: "loading" });
    setSelected(new Set());
    setResult(null);
    try {
      const { state } = await pmStatus(m, false);
      if (state !== "unlocked") {
        setPhase({ kind: "state", state });
        return;
      }
      const [list, doc] = await Promise.all([pmList(m, false), loadLinkDoc()]);
      setItems(list);
      setLinked(new Set(doc.links.filter((l) => l.manager === m).map((l) => l.itemId)));
      setPhase({ kind: "ready" });
    } catch (e) {
      setPhase({ kind: "error", message: String(e) });
    }
  }, []);

  useEffect(() => void load(manager), [manager, load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((i) => showAll || isSshCandidate(i))
      .filter((i) => !q || [i.title, i.host, i.username, i.vault].some((v) => v?.toLowerCase().includes(q)));
  }, [items, showAll, query]);

  const unlock = async () => {
    setBusy(true);
    try {
      await pmUnlock(manager, password);
      setPassword("");
      await load(manager);
    } catch (e) {
      setPhase({ kind: "error", message: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const importSelected = async () => {
    setBusy(true);
    try {
      const picked: PickedEntry[] = [];
      for (const item of items.filter((i) => selected.has(i.id))) {
        picked.push({ manager, item, secret: await pmRead(manager, item.id, false) });
      }
      const personal = teamIdOfVault(vaultId) === null;
      const res = await importIntoVault(toBundle(picked, personal), vaultId);
      const maps: Record<LinkedKind, Map<string, string>> = { key: res.keyIds, connection: res.connectionIds, identity: res.identityIds };
      const links: PmLink[] = [];
      for (const { item, secret } of picked) {
        const objects = (Object.keys(maps) as LinkedKind[])
          .map((kind) => ({ kind, id: maps[kind].get(eidOf(manager, item.id, kind)) }))
          .filter((o): o is { kind: LinkedKind; id: string } => !!o.id);
        if (objects.length > 0) links.push({ manager, itemId: item.id, objects, fields: await hashFields(secret), declined: {} });
      }
      await addLinks(links);
      setLinked((prev) => new Set([...prev, ...links.map((l) => l.itemId)]));
      setSelected(new Set());
      setResult(t(k("imported"), { count: res.imported, manager: NAMES[manager] }));
      onImported?.();
    } catch (e) {
      setPhase({ kind: "error", message: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="flex flex-col gap-3" data-pm-import>
      <div className="flex gap-1.5">
        {PM_MANAGERS.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setManager(m)}
            aria-pressed={manager === m}
            className={`px-2.5 py-1.5 rounded-lg text-sm border ${manager === m ? "border-(--t-accent) text-(--t-accent)" : "border-(--t-border-hover) text-(--t-text-primary)"}`}
          >
            {NAMES[m]}
          </button>
        ))}
      </div>
      <p className="text-xs text-(--t-text-dim) flex items-center gap-1.5">
        <Icon icon="lucide:info" width={11} />
        {t(k("hint"))}
      </p>

      {phase.kind === "loading" && <p className="text-sm text-(--t-text-dim)">{t(k("loading"))}</p>}
      {phase.kind === "error" && <p className="text-sm text-(--t-status-error)" role="alert">{phase.message}</p>}
      {phase.kind === "state" && phase.state === "missing" && <p className="text-sm text-(--t-text-dim)">{t(k("missing"), { cli: CLI[manager] })}</p>}
      {phase.kind === "state" && phase.state === "signedOut" && (
        <p className="text-sm text-(--t-text-dim)">
          {t(k("signedOut"))} <code className="font-mono">{SIGN_IN[manager]}</code>
        </p>
      )}
      {phase.kind === "state" && phase.state === "locked" && manager === "onepassword" && (
        <p className="text-sm text-(--t-text-dim)">{t(k("lockedOp"))}</p>
      )}
      {phase.kind === "state" && phase.state === "locked" && manager === "bitwarden" && (
        <form className="flex gap-2 items-center" onSubmit={(e) => { e.preventDefault(); void unlock(); }}>
          <input
            type="password"
            aria-label={t(k("masterPassword"))}
            placeholder={t(k("masterPassword"))}
            className={formInputClass}
            style={formInputStyle}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
          />
          <button type="submit" disabled={busy || !password} className="px-3 py-2 text-sm rounded-lg bg-(--t-accent) text-(--t-on-accent) disabled:opacity-50">
            {t(k("unlock"))}
          </button>
        </form>
      )}
      {phase.kind === "state" && (
        <button type="button" onClick={() => void load(manager)} className="self-start text-xs text-(--t-accent) hover:underline">
          {t(k("retry"))}
        </button>
      )}

      {phase.kind === "ready" && (
        <>
          <div className="flex gap-2 items-center">
            <input
              aria-label={t(k("search"))}
              placeholder={t(k("search"))}
              className={formInputClass}
              style={formInputStyle}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <label className="flex items-center gap-1.5 text-xs text-(--t-text-secondary) whitespace-nowrap">
              <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
              {t(k("all"))}
            </label>
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-(--t-text-dim)">{t(k("noEntries"))}</p>
          ) : (
            <ul className="flex flex-col max-h-72 overflow-y-auto rounded-lg border border-(--t-border)">
              {shown.map((i) => {
                const done = linked.has(i.id);
                return (
                  <li key={i.id} data-pm-item={i.id}>
                    <label className={`flex items-center gap-2 px-3 py-1.5 text-sm ${done ? "opacity-50" : ""}`}>
                      <input type="checkbox" disabled={done} checked={selected.has(i.id)} onChange={() => toggle(i.id)} aria-label={i.title} />
                      <Icon icon={i.kind === "sshKey" ? "lucide:key-round" : i.host ? "lucide:server" : "lucide:user"} width={14} />
                      <span className="flex-1 min-w-0 truncate text-(--t-text-primary)">{i.title}</span>
                      <span className="text-xs text-(--t-text-dim) truncate">
                        {done ? t(k("alreadyImported")) : [i.username, i.host].filter(Boolean).join("@")}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-(--t-text-dim)" role="status">{result}</span>
            <button
              type="button"
              disabled={busy || selected.size === 0}
              onClick={() => void importSelected()}
              className="px-3 py-2 text-sm rounded-lg bg-(--t-accent) text-(--t-on-accent) disabled:opacity-50"
            >
              {t(k("importSelected"), { count: selected.size })}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
