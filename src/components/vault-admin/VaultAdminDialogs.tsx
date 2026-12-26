import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { useTeamStore } from "@/stores/teamStore";
import { useVaultContents } from "@/hooks/useVaultContents";
import { OffboardingDialog } from "@/components/members/OffboardingDialog";
import { getMyUserId, type TeamMember } from "@/services/teamService";
import { logFailure } from "@/lib/logger";
import { deselectVault, useVaultAdminActions } from "./useVaultAdminActions";
import { makePrivateMemberMessage, type VaultAdminTarget } from "./vaultAdminTarget";

export type VaultDialog = "rename" | "makePrivate" | "delete" | "leave" | null;

function LeaveVaultDialog({ teamId, onClose, onDone }: { teamId: string; onClose: () => void; onDone?: () => void }) {
  const [me, setMe] = useState<TeamMember | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const myId = await getMyUserId();
      const store = useTeamStore.getState();
      if (!store.membersByTeam[teamId]) await store.loadMembers(teamId);
      const member = useTeamStore.getState().membersByTeam[teamId]?.find((m) => m.user_id === myId);
      if (!live) return;
      if (member) setMe(member);
      else onClose();
    })().catch((e) => { logFailure("leave vault: resolve own membership")(e); if (live) onClose(); });
    return () => { live = false; };
  }, [teamId]);

  if (!me) return null;
  return (
    <OffboardingDialog
      members={[me]}
      teamId={teamId}
      mode="leave"
      onClose={onClose}
      onDone={() => { deselectVault(teamId); onDone?.(); }}
    />
  );
}

export function VaultAdminDialogs({
  target, dialog, onClose, onRenamed, onDone, onConfirmed,
}: {
  target: VaultAdminTarget;
  dialog: VaultDialog;
  onClose: () => void;
  onRenamed?: (name: string) => void;
  onDone?: () => void;
  /** The confirm button of a delete / make-private was pressed (the Android page plays a haptic). */
  onConfirmed?: () => void;
}) {
  const { t } = useTranslation();
  const { membersByTeam } = useTeamStore();
  const counts = useVaultContents(target.teamId ?? target.vaultId ?? undefined);
  const { busy, rename, remove, makePrivate } = useVaultAdminActions(target, {
    onRenamed,
    onDone: () => { onClose(); onDone?.(); },
  });
  const [draft, setDraft] = useState(target.name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (dialog === "rename") { setDraft(target.name); inputRef.current?.focus(); }
  }, [dialog, target.name]);

  if (!dialog) return null;

  if (dialog === "leave") {
    return target.teamId ? <LeaveVaultDialog teamId={target.teamId} onClose={onClose} onDone={onDone} /> : null;
  }

  if (dialog === "rename") {
    const commit = () => {
      if (!draft.trim()) return;
      rename(draft);
      onClose();
    };
    return (
      <Modal onClose={onClose} onEnter={commit}>
        <ModalCard className="p-6 flex flex-col gap-4 min-w-[21.333rem]">
          <label htmlFor="vault-rename" className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">
            {t("settings.vaults.general.vaultNameLabel")}
          </label>
          <input
            id="vault-rename"
            ref={inputRef}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="form-input px-3 py-2 rounded-lg text-sm outline-hidden"
            style={{ background: "var(--t-bg-input)", border: "1px solid var(--t-border)", color: "var(--t-text-primary)" }}
          />
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="btn btn-secondary px-4 py-2 rounded-lg text-sm font-medium">
              {t("common.action.cancel")}
            </button>
            <button onClick={commit} disabled={!draft.trim()} className="btn btn-primary px-4 py-2 rounded-lg text-sm font-medium">
              {t("settings.vaults.general.save")}
            </button>
          </div>
        </ModalCard>
      </Modal>
    );
  }

  if (dialog === "delete") {
    const items = counts.filter((c) => c.count > 0).map((c) => c.count).reduce((a, b) => a + b, 0);
    return (
      <ConfirmModal
        title={t("settings.vaults.general.deleteVault.title")}
        message={t(target.teamId ? "settings.vaults.general.deleteVault.confirmDescTeam" : "settings.vaults.general.deleteVault.confirmDesc", { count: items })}
        confirmLabel={t("settings.vaults.general.deleteVault.confirmBtn")}
        busy={busy}
        busyLabel={t("settings.vaults.general.deleteVault.deleting")}
        onConfirm={() => { onConfirmed?.(); void remove(); }}
        onCancel={onClose}
      />
    );
  }

  const memberN = target.teamId ? (membersByTeam[target.teamId]?.length ?? 0) : 0;
  return (
    <ConfirmModal
      tone="warning"
      title={t("settings.vaults.general.makePrivate.title")}
      message={makePrivateMemberMessage(memberN, t, {
        others: "settings.vaults.general.makePrivate.confirm",
        alone: "settings.vaults.general.makePrivate.confirmAll",
      })}
      confirmLabel={t("settings.vaults.general.makePrivate.confirmBtn")}
      busy={busy}
      busyLabel={t("settings.vaults.general.makePrivate.converting")}
      onConfirm={() => { onConfirmed?.(); void makePrivate(); }}
      onCancel={onClose}
    />
  );
}
