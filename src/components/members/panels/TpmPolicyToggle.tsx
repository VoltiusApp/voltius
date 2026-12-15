import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Toggle } from "@/components/shared/Toggle";
import { useBusinessLock } from "@/hooks/useBusinessLock";
import { whenWritable } from "@/services/previewGuard";
import { runTeamAction } from "@/services/teamActionFeedback";
import { getTeamPolicy, PolicyRevisionMismatch, putTeamPolicy, type StoredTeamPolicy } from "@/services/teamService";
import { TPM_POLICY_KEY } from "@/services/tpmPolicy";
import { useTeamStore } from "@/stores/teamStore";

export function TpmPolicyToggle({ teamId }: { teamId: string }) {
  const { t } = useTranslation();
  const { locked } = useBusinessLock(teamId);
  const teamRevision = useTeamStore((s) => s.teams.find((x) => x.id === teamId)?.policy_revision);
  const [stored, setStored] = useState<StoredTeamPolicy | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const loadedRevision = useRef<number | null>(null);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const next = await getTeamPolicy(teamId);
      if (mine !== seq.current) return;
      loadedRevision.current = next?.revision ?? null;
      setStored(next);
    } catch {
      // The policy card reports load failures.
    }
  }, [teamId]);

  useEffect(() => {
    if (loadedRevision.current !== teamRevision) void reload();
  }, [reload, teamRevision]);

  const save = whenWritable(async (on: boolean) => {
    if (!stored) return;
    const { [TPM_POLICY_KEY]: _, ...rest } = stored.policy?.policy ?? {};
    const next = { version: stored.policy?.version ?? 1, policy: on ? { ...rest, [TPM_POLICY_KEY]: true } : rest };
    setBusy(true);
    try {
      await runTeamAction({
        pending: t("members.security.saving"),
        success: t("members.security.saved"),
        run: () => putTeamPolicy(teamId, next, stored.revision),
      });
    } catch (e) {
      if (!(e instanceof PolicyRevisionMismatch)) return;
    } finally {
      setBusy(false);
    }
    await Promise.all([reload(), useTeamStore.getState().loadTeams()]);
  });

  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm font-medium text-(--t-text-primary)">{t("members.security.requireTpm")}</p>
        <p className="text-xs mt-0.5 text-(--t-text-dim)">{t("members.security.requireTpmDesc")}</p>
      </div>
      <Toggle
        checked={stored?.policy?.policy[TPM_POLICY_KEY] === true}
        disabled={busy || locked || !stored}
        onChange={(on) => void save(on)}
        aria-label={t("members.security.requireTpm")}
      />
    </div>
  );
}
