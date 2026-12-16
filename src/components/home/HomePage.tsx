import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RecentHostsSection } from "./RecentHostsSection";
import { VaultsOverview } from "./VaultsOverview";
import { TeamSessions } from "@/components/hosts/TeamSessions";
import { AllHostsView } from "./AllHostsView";
import { ActionButton, FirstRunPanel } from "./FirstRunPanel";
import { ConnectPrompt, useNewHost } from "./ConnectPrompt";
import { useUIStore } from "@/stores/uiStore";
import { useTeamStore } from "@/stores/teamStore";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { useShortcutHint } from "@/stores/shortcutStore";
import { useAllConnections } from "@/hooks/useAllConnections";

function greetingKey(): string {
  const h = new Date().getHours();
  if (h < 12) return "home.greeting.morning";
  if (h < 18) return "home.greeting.afternoon";
  return "home.greeting.evening";
}

function SearchEverything() {
  const { t } = useTranslation();
  const setOmniOpen = useUIStore((s) => s.setOmniOpen);
  const omniHint = useShortcutHint("omni");
  if (!omniHint) return null;
  return (
    <button
      type="button"
      onClick={() => setOmniOpen(true)}
      className="flex items-center gap-2 text-sm text-(--t-text-secondary) hover:text-(--t-text-primary) transition-colors"
    >
      {t("home.connect.searchEverything")}
      <kbd className="font-mono text-2xs px-1.5 py-0.5 rounded-sm bg-(--t-bg-elevated) border border-(--t-border)">{omniHint}</kbd>
    </button>
  );
}

/** One row: the connect field takes the free width, the quick actions sit beside it (they wrap below on a narrow window). */
function LauncherBar() {
  const { t } = useTranslation();
  const openImportExport = useUIStore((s) => s.openImportExport);
  const newHost = useNewHost();

  return (
    <section aria-label={t("home.connect.label")} className="mb-8 flex flex-wrap items-start gap-x-3 gap-y-3">
      <div className="flex-1 min-w-[24rem]">
        <ConnectPrompt placeholder={t("home.connect.placeholder")} searchFallback />
      </div>
      <div className="flex items-center gap-2">
        <ActionButton large icon="lucide:plus" label={t("hosts.toolbar.newHost")} onClick={newHost} />
        <ActionButton large icon="lucide:download" label={t("home.quickActions.import")} onClick={() => openImportExport("import")} />
        <ActionButton large icon="lucide:upload" label={t("home.quickActions.export")} onClick={() => openImportExport("export")} />
      </div>
    </section>
  );
}

export default function HomePage() {
  const { t } = useTranslation();
  const [subView, setSubView] = useState<"all-hosts" | null>(null);
  const firstRun = useAllConnections().length === 0;
  const inTeam = useTeamStore((s) => s.teams.length > 0);
  const hasLiveSessions = useTeamSessionStore((s) => s.activeSessions.length > 0);

  if (subView === "all-hosts") {
    return <AllHostsView onBack={() => setSubView(null)} />;
  }

  return (
    <div className="h-full overflow-y-auto chrome-canvas focus-ring-scope">
      <div className="px-(--page-gutter) pt-5 pb-8">
        <div className="flex items-baseline justify-between gap-4 mb-6">
          <h1 className="text-2xl font-semibold text-(--t-text-primary)">{t(greetingKey())}</h1>
          {!firstRun && <SearchEverything />}
        </div>
        {firstRun ? <FirstRunPanel /> : <LauncherBar />}
        {(inTeam || hasLiveSessions) && <TeamSessions />}
        <RecentHostsSection onSeeAll={() => setSubView("all-hosts")} />
        {(!firstRun || inTeam) && <VaultsOverview />}
      </div>
    </div>
  );
}
