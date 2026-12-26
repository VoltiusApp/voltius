import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { AdaptiveDialog, DialogActions, DialogButton } from "@/components/shared/AdaptiveDialog";
import { tint } from "@/components/shared/selectableChip";
import { unknownVaultLabel } from "@/hooks/accessibleVaults";
import { personalVaults, vaultById } from "@/services/vaultLookup";
import { useVaultStore } from "@/stores/vaultStore";
import { closeVaultHistory, offerVaultHistoryTrial } from "@/stores/vaultHistoryDialogStore";
import { useIsMobile } from "@/utils/platform";
import { versionWhen, type ChangeCounts } from "./presentation";
import { useVaultHistory, type VaultHistoryState } from "./useVaultHistory";

/**
 * Names the vault a row belongs to when the account has several personal vaults, and always
 * when that vault is gone: a restored row lands under the sidebar's "unknown vault" entry.
 */
export function useVaultName(): (id: string | undefined) => string | null {
  const vaults = useVaultStore((s) => s.vaults);
  const several = personalVaults(vaults).length > 1;
  return (id) => {
    const vault = vaultById(vaults, id ?? "personal");
    if (!vault) return unknownVaultLabel(id!);
    return several ? vault.name : null;
  };
}

export function HistoryIcon({ color, icon = "lucide:history" }: { color: string; icon?: string }) {
  return (
    <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: tint(color, 15) }}>
      <Icon icon={icon} width={16} style={{ color }} />
    </div>
  );
}

/** The history state plus what both layouts do with it: the Pro offer on 402 and the restore-all confirmation. */
export function useVaultHistoryScreen() {
  const h = useVaultHistory();
  const [confirm, setConfirm] = useState<ChangeCounts | null>(null);

  useEffect(() => {
    if (!h.paymentRequired) return;
    closeVaultHistory();
    offerVaultHistoryTrial();
  }, [h.paymentRequired]);

  const askRestoreAll = async () => {
    const counts = await h.prepareRestoreAll();
    if (counts) setConfirm(counts);
  };
  const confirmRestoreAll = async () => {
    if (await h.restoreEverything()) closeVaultHistory();
    else setConfirm(null);
  };

  return {
    h,
    when: h.version ? versionWhen(h.version.capturedAt) : null,
    canRestoreAll: !!h.changes?.length && !h.busy,
    askRestoreAll,
    confirm,
    cancelConfirm: () => setConfirm(null),
    confirmRestoreAll,
  };
}

/** The selected version, the vault now and what changed between them, once there is something to list. */
export function listedChanges(h: VaultHistoryState) {
  if (h.error || h.loading || !h.changes?.length || !h.current || !h.version || !("payload" in h.version)) return null;
  return { then: h.version.payload, now: h.current, changes: h.changes };
}

/** What shows instead of the list (`listedChanges` is null): error, spinner or an empty-state line. */
export function HistoryStatus({ h }: { h: VaultHistoryState }) {
  const { t } = useTranslation();
  const notice = (text: string) => <p className="text-xs text-(--t-text-dim) py-6 text-center">{text}</p>;
  if (h.error) return notice(h.error);
  if (h.loading) {
    return (
      <div className="flex justify-center py-6">
        <Icon icon="lucide:loader-circle" width={16} className="animate-spin text-(--t-accent)" />
      </div>
    );
  }
  if (!h.versions?.length) return notice(t("shared.vaultHistory.empty"));
  if (h.unreadable) return notice(t("shared.vaultHistory.unreadable"));
  return notice(t("shared.vaultHistory.noChanges"));
}

const CONFIRM_LINES = [
  ["removed", "confirmRemoved"],
  ["modified", "confirmModified"],
  ["added", "confirmAdded"],
] as const;

/** A card on desktop, a bottom sheet on phones. */
export function VaultRestoreConfirm({ counts, when, busy, onCancel, onConfirm }: {
  counts: ChangeCounts;
  when: { day: string; time: string };
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const indent = useIsMobile() ? "" : "pl-11";
  return (
    <AdaptiveDialog
      onClose={busy ? () => {} : onCancel}
      title={t("shared.vaultHistory.confirmTitle", when)}
      icon="lucide:history"
      accent="var(--t-status-warning)"
      className="w-[420px] p-5 space-y-3"
      footer={
        <DialogActions className="pt-1">
          <DialogButton tone="secondary" compact disabled={busy} onClick={onCancel}>{t("shared.vaultHistory.cancel")}</DialogButton>
          <DialogButton tone="primary" compact disabled={busy} onClick={onConfirm}>
            {busy && <Icon icon="lucide:loader-circle" width={12} className="inline mr-1 -mt-0.5 animate-spin" />}
            {t("shared.vaultHistory.restore")}
          </DialogButton>
        </DialogActions>
      }
    >
      <ul className={`text-xs text-(--t-text-muted) space-y-1 ${indent}`}>
        {CONFIRM_LINES.filter(([kind]) => counts[kind] > 0).map(([kind, key]) => (
          <li key={kind}>{t(`shared.vaultHistory.${key}`, { count: counts[kind] })}</li>
        ))}
      </ul>
      <p className={`text-xs text-(--t-text-dim) ${indent}`}>{t("shared.vaultHistory.confirmBody")}</p>
    </AdaptiveDialog>
  );
}
