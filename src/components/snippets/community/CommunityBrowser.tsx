import { useEffect, useMemo, useState } from "react";
import { cardGridProps } from "@/components/shared/cardGrid";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { fetchCatalog } from "@/services/snippetCatalogFetch";
import type { CatalogEntry } from "@/services/snippetCatalog";
import { EntryCard } from "./EntryCard";
import { EntryDetail } from "./EntryDetail";
import { searchMatcher } from "@/utils/search";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";

function Section({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null;
  return (
    <div className="mb-5">
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">
          {label}
          <span className="ml-2 font-normal normal-case tracking-normal">{count}</span>
        </p>
      </div>
      {children}
    </div>
  );
}

export function CommunityBrowser({ search, layout, onInstalled, toolbar }: {
  search: string;
  layout: "grid" | "list";
  onInstalled: (count: number) => void;
  toolbar?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<CatalogEntry[] | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  useBackInterceptor(openId !== null, () => setOpenId(null));

  useEffect(() => {
    let cancelled = false;
    setEntries(null);
    setError(null);
    fetchCatalog()
      .then(({ entries, fromCache }) => {
        if (cancelled) return;
        setEntries(entries);
        setFromCache(fromCache);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(String((e as Error)?.message ?? e));
      });
    return () => { cancelled = true; };
  }, [reloadKey]);

  const filtered = useMemo(() => {
    const match = searchMatcher(search);
    return (entries ?? []).filter(e => match(e.name, e.description, e.author, ...e.tags));
  }, [entries, search]);

  const open = entries?.find(e => e.id === openId);
  if (open) {
    return <EntryDetail entry={open} onBack={() => setOpenId(null)} onInstalled={onInstalled} />;
  }

  const packs = filtered.filter(e => e.kind === "pack");
  const singles = filtered.filter(e => e.kind === "snippet");

  return (
    <div className="flex flex-col gap-4 h-full min-h-0">
      {toolbar}
      {error ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16">
          <Icon icon="lucide:cloud-off" width={28} className="text-(--t-text-dim)" />
          <p className="text-sm text-(--t-text-muted)">{t("snippets.community.loadFailed")}</p>
          <button
            onClick={() => setReloadKey(k => k + 1)}
            className="text-xs px-3 py-1.5 rounded-lg text-(--t-text-primary)"
            style={{ background: "var(--t-bg-elevated)", border: "1px solid var(--t-border)" }}
          >
            {t("snippets.community.retry")}
          </button>
        </div>
      ) : !entries ? (
        <p className="text-sm text-(--t-text-dim) py-16 text-center">{t("snippets.community.loading")}</p>
      ) : (
        <>
          {fromCache && (
            <span className="text-xs flex items-center gap-1.5 text-(--t-text-dim)">
              <Icon icon="lucide:cloud-off" width={12} />
              {t("snippets.community.offline")}
            </span>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto pr-1">
            {filtered.length === 0 ? (
              <p className="text-sm text-(--t-text-dim) py-16 text-center">
                {entries.length === 0 ? t("snippets.community.empty") : t("snippets.community.noResults", { search })}
              </p>
            ) : (
              <>
                <Section label={t("snippets.community.packs")} count={packs.length}>
                  <div {...cardGridProps(layout, "card")}>
                    {packs.map(e => <EntryCard key={e.id} entry={e} layout={layout} onOpen={() => setOpenId(e.id)} />)}
                  </div>
                </Section>
                <Section label={t("snippets.community.snippets")} count={singles.length}>
                  <div {...cardGridProps(layout, "card")}>
                    {singles.map(e => <EntryCard key={e.id} entry={e} layout={layout} onOpen={() => setOpenId(e.id)} />)}
                  </div>
                </Section>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
