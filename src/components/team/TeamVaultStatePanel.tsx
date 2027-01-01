/**
 * The panel a shell shows in place of a team vault's pages when the vault
 * cannot show its contents (issue #70). Shared by MainPanel and MobileShell so
 * the copy, the statuses and the recovery actions exist once.
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useTeamStore } from "@/stores/teamStore";
import { useUIStore } from "@/stores/uiStore";
import { fetchTeamData } from "@/services/teamVaultSync";
import { ownerLabel } from "@/services/teamVaultFirstAccess";
import { checkForUpdate } from "@/services/updater";
import { useUpdateChecksOff } from "@/services/updatePolicy";
import { ManagedWhen } from "@/components/shared/ManagedNote";
import { EmptyState } from "@/components/shared/EmptyState";
import { PasskeyWaiting, wasCancelled } from "@/components/shared/TwoFactorStep";
import { reopenWithCompany } from "@/services/companySignIn";
import type { Team } from "@/services/teamService";
import { isMobilePlatform, usePlatform } from "@/utils/platform";
import { isPrimaryOwner } from "@/services/permissions";
import { useMyUserId } from "@/hooks/useMyUserId";

const DAILY = 1;

function CompanySignInNeeded({ team, company }: { team: Team; company: NonNullable<Team["company_sign_in"]> }) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const P = "layout.mainPanel.teamVault";
  const elsewhere = platform !== null && isMobilePlatform(platform) ? t(`${P}.companyOnComputer`) : null;

  const signIn = async () => {
    setError("");
    setWaiting(true);
    try {
      await reopenWithCompany(team);
    } catch (e) {
      if (!wasCancelled(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWaiting(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col px-4 bg-(--t-bg-base)">
      <EmptyState
        icon="lucide:building-2"
        title={t(`${P}.companyTitle`, { company: company.name })}
        body={elsewhere ?? t(company.max_age_days === DAILY ? `${P}.companyBodyDaily` : `${P}.companyBodyWeekly`)}
        action={waiting ? undefined : {
          icon: "lucide:log-in",
          label: t("layout.provider.continueWith", { provider: company.name }),
          onClick: () => void signIn(),
          disabledReason: elsewhere,
        }}
      >
        {waiting && <PasskeyWaiting />}
        {error && <p role="alert" className="text-xs max-w-[22rem] text-(--t-status-error)">{error}</p>}
      </EmptyState>
    </div>
  );
}

export default function TeamVaultStatePanel({
  status,
  teamId,
}: {
  status: string;
  teamId: string;
}) {
  const { t } = useTranslation();
  const team = useTeamStore((s) => s.teams.find((t) => t.id === teamId));
  const members = useTeamStore((s) => s.membersByTeam[teamId]);
  const loadMembers = useTeamStore((s) => s.loadMembers);
  const myUserId = useMyUserId();
  const isOwner = isPrimaryOwner(team, myUserId);
  const checksOff = useUpdateChecksOff();

  // The waiting copy names the owner the user is waiting on, so the roster has
  // to be there — this panel replaces the pages that would otherwise load it.
  useEffect(() => {
    if (status === "awaiting_key" && !members) loadMembers(teamId).catch(() => {});
  }, [status, members, teamId, loadMembers]);

  // Generic until the handle resolves: a name flashing in from blank reads worse
  // than the sentence that never had one.
  const owner = ownerLabel(team, members);

  const configs: Record<string, { icon: string; title: string; body: string }> = {
    offline: {
      icon: "lucide:cloud-off",
      title: t("layout.mainPanel.teamVault.offlineTitle"),
      body: t("layout.mainPanel.teamVault.offlineBody"),
    },
    forbidden: {
      icon: "lucide:shield-off",
      title: t("layout.mainPanel.teamVault.forbiddenTitle"),
      body: t("layout.mainPanel.teamVault.forbiddenBody"),
    },
    plan_lapsed: {
      icon: "lucide:lock",
      title: t("layout.mainPanel.teamVault.planLapsedTitle"),
      body: t("layout.mainPanel.teamVault.planLapsedBody"),
    },
    // Member has joined the team but no vault owner has distributed a key yet
    // (issue #41). Distinct from a hard error — a key-holder self-heals this on
    // their next sync, so present it as a benign waiting state, not a failure.
    awaiting_key: {
      icon: "lucide:clock",
      title: t("layout.mainPanel.teamVault.waitingForAccessTitle"),
      body: owner
        ? t("layout.mainPanel.teamVault.waitingForAccessBodyNamed", { owner: `@${owner}` })
        : t("layout.mainPanel.teamVault.waitingForAccessBody"),
    },
    payment_required: {
      icon: "lucide:credit-card",
      title: t("layout.mainPanel.teamVault.paymentRequiredTitle"),
      body: isOwner
        ? t("layout.mainPanel.teamVault.paymentRequiredBodyOwner")
        : t("layout.mainPanel.teamVault.paymentRequiredBodyMember"),
    },
    // No Try again: it repeats the same failing unwrap. Only a password sign-in
    // recovers the secrets (#228).
    key_mismatch: {
      icon: "lucide:key-round",
      title: t("layout.mainPanel.teamVault.keyMismatchTitle"),
      body: t("layout.mainPanel.teamVault.keyMismatchBody"),
    },
    undecryptable: {
      icon: "lucide:file-lock",
      title: t("layout.mainPanel.teamVault.undecryptableTitle"),
      body: t("layout.mainPanel.teamVault.undecryptableBody"),
    },
    error: {
      icon: "lucide:triangle-alert",
      title: t("layout.mainPanel.teamVault.errorTitle"),
      body: t("layout.mainPanel.teamVault.errorBody"),
    },
    update_required: {
      icon: "lucide:circle-arrow-up",
      title: t("layout.mainPanel.teamVault.updateRequiredTitle"),
      body: t("layout.mainPanel.teamVault.updateRequiredBody"),
    },
  };

  if (status === "company_sign_in" && team?.company_sign_in) {
    return <CompanySignInNeeded key={team.id} team={team} company={team.company_sign_in} />;
  }

  const cfg = configs[status] ?? configs.error;

  const openBilling = () => {
    useUIStore.getState().openSettings("account");
  };

  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-4 bg-(--t-bg-base)">
      <div
        className="flex items-center justify-center rounded-3xl w-[5.333rem] h-[5.333rem] text-(--t-text-dim)"
        style={{
          background: "linear-gradient(135deg, var(--t-bg-elevated) 0%, var(--t-bg-card) 100%)",
          border: "1px solid var(--t-border)",
        }}
      >
        <Icon icon={cfg.icon} width={36} />
      </div>
      <div className="flex flex-col items-center gap-1.5 text-center max-w-xs">
        <span className="text-base font-semibold text-(--t-text-primary)">{cfg.title}</span>
        <span className="text-sm text-(--t-text-dim)">{cfg.body}</span>
        {status === "payment_required" && isOwner && (
          <button
            onClick={openBilling}
            className="mt-2 text-sm px-3 py-1.5 rounded-lg"
            style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
          >
            {t("layout.mainPanel.manageSubscription")}
          </button>
        )}
        {status === "update_required" && (
          <ManagedWhen locked={checksOff}>
            <button
              onClick={() => void checkForUpdate()}
              className="mt-2 text-sm px-3 py-1.5 rounded-lg"
              style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
            >
              {t("layout.mainPanel.checkForUpdates")}
            </button>
          </ManagedWhen>
        )}
        {(!status || status === "error" || status === "awaiting_key" || status === "undecryptable") && (
          <button
            onClick={() => fetchTeamData(teamId).catch(() => {})}
            className="mt-2 text-sm px-3 py-1.5 rounded-lg"
            style={{ background: "var(--t-bg-elevated)", color: "var(--t-text-primary)", border: "1px solid var(--t-border)" }}
          >
            {t("layout.mainPanel.tryAgain")}
          </button>
        )}
      </div>
    </div>
  );
}
