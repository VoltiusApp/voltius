import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import MobilePanelHeader from "../panels/MobilePanelHeader";
import MobileFilterBar from "../MobileFilterBar";
import KnownHostActionsSheet from "../sheets/KnownHostActionsSheet";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { KnownHostBadges } from "@/components/known-hosts/KnownHostBadges";
import { HostAuthoritiesSection } from "@/components/known-hosts/HostAuthoritiesSection";
import { useKnownHostStore } from "@/stores/knownHostStore";
import { fingerprintLabel } from "@/services/knownHosts";
import type { KnownHost } from "@/types";
import { compareStrings } from "@/utils/localeFormat";
import { useSearchMatcher } from "@/utils/search";
import { hostAndPort } from "@/utils/connectionType";

export default function MobileKnownHostsScreen() {
  const { t } = useTranslation();
  const knownHosts = useKnownHostStore((s) => s.knownHosts);
  const [search, setSearch] = useState("");
  const [sheetHost, setSheetHost] = useState<KnownHost | null>(null);
  useEffect(() => { void useKnownHostStore.getState().loadKnownHosts(); }, []);
  const q = search.trim();
  const match = useSearchMatcher(q);
  const filtered = useMemo(() =>
    [...knownHosts]
      .filter((h) => match(h.host, h.name))
      .sort((a, b) => compareStrings(a.host + a.port, b.host + b.port)),
    [knownHosts, match]);

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)">
      <MobilePanelHeader title={t("mobile.morePages.knownHosts")} />
      <MobileFilterBar value={search} onChange={setSearch} placeholder={t("mobile.knownHostsScreen.filterPlaceholder")} />
      <div className="flex-1 overflow-y-auto pb-4">
        {filtered.length === 0 ? (
          <p className="text-center text-sm text-(--t-text-dim) px-6 py-16">
            {q ? t("mobile.knownHostsScreen.noSearchMatches") : t("mobile.knownHostsScreen.empty")}
          </p>
        ) : filtered.map((h) => (
          <button key={h.id} data-knownhost-row className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-(--t-bg-card)"
            onClick={() => setSheetHost(h)}>
            <AvatarTile icon="lucide:fingerprint-pattern" iconSize={18} className="w-10 h-10 rounded-xl shrink-0" />
            <span className="flex flex-col min-w-0 flex-1">
              <span className="flex items-center gap-1 min-w-0">
                <span className="text-sm font-medium text-(--t-text-primary) truncate">{h.name ?? hostAndPort(h)}</span>
                <KnownHostBadges host={h} />
              </span>
              <span className="text-xs text-(--t-text-dim) font-mono truncate">{fingerprintLabel(h.fingerprint, t)}</span>
            </span>
          </button>
        ))}
        <HostAuthoritiesSection className="px-4 pt-6" canEdit filter={(a) => match(a.patterns, a.comment)} />
      </div>
      {sheetHost && <KnownHostActionsSheet host={sheetHost} onClose={() => setSheetHost(null)} />}
    </div>
  );
}
