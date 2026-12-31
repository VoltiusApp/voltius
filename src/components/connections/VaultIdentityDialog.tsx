import { WorkspaceOverlay } from "@/components/shared/WindowPortal";
import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { AdaptiveDialog, DialogActions, DialogButton } from "@/components/shared/AdaptiveDialog";
import { useIdentityPickStore } from "@/stores/identityPickStore";
import { useVaultIdentityDialogStore } from "@/stores/vaultIdentityDialogStore";
import { notifyError } from "@/utils/notifyError";
import { useVaultPickChoices } from "@/hooks/useCredentialPlan";
import { choiceHover } from "@/components/shared/selectableChip";
import { useIdentityBlockedReason } from "@/hooks/useIdentityBlockedReason";
import { useTeamName } from "@/hooks/useTeamName";

function Choice({ icon, title, subtitle, selected, disabledReason, onClick }: { icon: string; title: string; subtitle: string; selected: boolean; disabledReason?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!!disabledReason}
      className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm text-left bg-(--t-bg-elevated) border${disabledReason ? " opacity-50" : choiceHover(selected)}`}
      style={{ borderColor: selected ? "var(--t-accent)" : "var(--t-border)" }}
    >
      <Icon icon={icon} width={14} className={selected ? "shrink-0 text-(--t-accent)" : "shrink-0 text-(--t-text-dim)"} />
      <div className="flex-1 min-w-0">
        <p className="text-xs font-medium text-(--t-text-primary) truncate">{title}</p>
        <p className="text-xs text-(--t-text-dim) truncate">{disabledReason ?? subtitle}</p>
      </div>
      {selected && <Icon icon="lucide:check" width={13} className="text-(--t-accent)" />}
    </button>
  );
}

export function VaultIdentityDialog({ teamId, onClose }: { teamId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const choices = useVaultPickChoices(teamId);
  const blockedReason = useIdentityBlockedReason({ id: "", vault_id: teamId, identity_id: useIdentityPickStore((s) => s.byTeam[teamId]) });
  const current = useIdentityPickStore((s) => s.byTeam[teamId] ?? null);
  const setVaultDefault = useIdentityPickStore((s) => s.setVaultDefault);
  const vault = useTeamName(teamId);
  const [selected, setSelected] = useState<string | null>(current);

  const save = () => {
    void setVaultDefault(teamId, selected).then(onClose, notifyError);
  };

  return (
    <AdaptiveDialog
      onClose={onClose}
      onEnter={save}
      title={t("connections.vaultIdentity.title", { vault })}
      subtitle={t("connections.vaultIdentity.subtitle")}
      icon="lucide:user-round-cog"
      className="p-6 flex flex-col gap-5"
      style={{ width: "24rem" }}
      footer={
        <DialogActions className="pt-1">
          <DialogButton tone="secondary" onClick={onClose}>{t("common.action.cancel")}</DialogButton>
          <DialogButton tone="primary" onClick={save}>{t("common.action.save")}</DialogButton>
        </DialogActions>
      }
    >
      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-medium text-(--t-text-secondary)">{t("connections.vaultIdentity.useOn", { vault })}</label>
        {choices.map((c) => (
          <Choice key={c.id} icon="lucide:user-round" title={c.name ?? c.username} subtitle={c.username} selected={selected === c.id} disabledReason={blockedReason(c)} onClick={() => setSelected(c.id)} />
        ))}
        <Choice icon="lucide:info" title={t("connections.vaultIdentity.none")} subtitle={t("connections.vaultIdentity.noneHint")} selected={selected === null} onClick={() => setSelected(null)} />
        <p className="text-xs text-(--t-text-dim) mt-1">{t("connections.vaultIdentity.footnote")}</p>
      </div>
    </AdaptiveDialog>
  );
}

export function VaultIdentityDialogHost() {
  const teamId = useVaultIdentityDialogStore((s) => s.teamId);
  const windowId = useVaultIdentityDialogStore((s) => s.windowId);
  const close = useVaultIdentityDialogStore((s) => s.close);
  return teamId ? <WorkspaceOverlay key={teamId} windowId={windowId}><VaultIdentityDialog teamId={teamId} onClose={close} /></WorkspaceOverlay> : null;
}
