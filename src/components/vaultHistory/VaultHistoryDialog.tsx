import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { DialogButton } from "@/components/shared/AdaptiveDialog";
import { ProBadge } from "@/components/shared/ProBadge";
import { tint } from "@/components/shared/selectableChip";
import { unknownVaultLabel } from "@/hooks/accessibleVaults";
import { personalVaults, vaultById } from "@/services/vaultLookup";
import { useVaultStore } from "@/stores/vaultStore";
import { closeVaultHistory, offerVaultHistoryTrial, useVaultHistoryDialogStore } from "@/stores/vaultHistoryDialogStore";
import { changeDetail, versionWhen, type ChangeCounts } from "./presentation";
import { useVaultHistory } from "./useVaultHistory";
import { VaultTimeline } from "./VaultTimeline";
import { VaultChangeRow } from "./VaultChangeRow";
import { VaultCompareTable } from "./VaultCompareTable";

/** Mounted once in App; opened with `openVaultHistory()`. */
export function VaultHistoryDialog() {
  const open = useVaultHistoryDialogStore((s) => s.open);
  return open ? <DesktopVaultHistory /> : null;
}

/**
 * Names the vault a row belongs to when the account has several personal vaults, and always
 * when that vault is gone: a restored row lands under the sidebar's "unknown vault" entry.
 */
function useVaultName(): (id: string | undefined) => string | null {
  const vaults = useVaultStore((s) => s.vaults);
  const several = personalVaults(vaults).length > 1;
  return (id) => {
    const vault = vaultById(vaults, id ?? "personal");
    if (!vault) return unknownVaultLabel(id!);
    return several ? vault.name : null;
  };
}

function HistoryIcon({ color }: { color: string }) {
  return (
    <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: tint(color, 15) }}>
      <Icon icon="lucide:history" width={16} style={{ color }} />
    </div>
  );
}

const CONFIRM_LINES = [
  ["removed", "confirmRemoved"],
  ["modified", "confirmModified"],
  ["added", "confirmAdded"],
] as const;

function DesktopVaultHistory() {
  const { t } = useTranslation();
  const h = useVaultHistory();
  const vaultName = useVaultName();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ChangeCounts | null>(null);

  useEffect(() => {
    if (!h.paymentRequired) return;
    closeVaultHistory();
    offerVaultHistoryTrial();
  }, [h.paymentRequired]);

  useEffect(() => setExpanded(null), [h.selectedId]);

  const when = h.version ? versionWhen(h.version.capturedAt) : null;
  const canRestoreAll = !!h.changes?.length && !h.busy;

  const askRestoreAll = async () => {
    const counts = await h.prepareRestoreAll();
    if (counts) setConfirm(counts);
  };
  const confirmRestoreAll = async () => {
    if (await h.restoreEverything()) closeVaultHistory();
    else setConfirm(null);
  };

  const notice = (text: string) => <p className="text-xs text-(--t-text-dim) py-6 text-center">{text}</p>;
  const body = () => {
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
    if (!h.changes?.length || !when || !h.current || !h.version || !("payload" in h.version)) {
      return notice(t("shared.vaultHistory.noChanges"));
    }
    const thenSecrets = h.version.payload.secrets;
    const nowSecrets = h.current.secrets;
    return (
      <>
        <p className="text-xs text-(--t-text-dim) mb-2">{t("shared.vaultHistory.changesSince", { count: h.changes.length, ...when })}</p>
        <div className="space-y-1.5">
          {h.changes.map((c) => {
            const key = `${c.file}:${c.id}`;
            return (
              <VaultChangeRow
                key={key}
                change={c}
                detail={changeDetail(t, c, vaultName(c.vaultId))}
                expanded={expanded === key}
                busy={h.busy}
                onToggleCompare={() => setExpanded(expanded === key ? null : key)}
                onRestore={() => void h.recover(c)}
              >
                <VaultCompareTable
                  change={c}
                  thenLabel={t("shared.vaultHistory.compareThen", when)}
                  thenSecrets={thenSecrets}
                  nowSecrets={nowSecrets}
                />
              </VaultChangeRow>
            );
          })}
        </div>
      </>
    );
  };

  return (
    <>
      <Modal onClose={closeVaultHistory}>
        <ModalCard solid className="w-[min(780px,calc(100vw-2rem))] max-h-[86vh] flex flex-col overflow-hidden">
          <div className="flex items-center gap-3 px-5 py-4 border-b border-(--t-border)">
            <HistoryIcon color="var(--t-accent)" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-(--t-text-bright)">{t("shared.vaultHistory.title")}</h2>
              <p className="text-xs text-(--t-text-dim)">{t("shared.vaultHistory.subtitle")}</p>
            </div>
            <ProBadge />
            <button onClick={closeVaultHistory} aria-label={t("shared.vaultHistory.close")} className="vt-icon-btn text-(--t-text-dim) hover:text-(--t-text-primary)">
              <Icon icon="lucide:x" width={16} />
            </button>
          </div>

          {!!h.versions?.length && <VaultTimeline versions={h.versions} selectedId={h.selectedId} onSelect={(id) => void h.select(id)} />}

          <div className="flex-1 overflow-auto px-5 py-3">{body()}</div>

          <div className="flex items-center gap-3 px-5 py-3 border-t border-(--t-border) bg-(--t-bg-elevated)">
            <Icon icon="lucide:shield-check" width={14} className="text-(--t-text-dim) shrink-0" />
            <p className="text-[11px] text-(--t-text-dim) flex-1">{t("shared.vaultHistory.footer")}</p>
            <DialogButton tone="primary" compact disabled={!canRestoreAll} onClick={() => void askRestoreAll()}>
              {t("shared.vaultHistory.restoreAll")}
            </DialogButton>
          </div>
        </ModalCard>
      </Modal>
      {confirm && when && (
        <Modal onClose={() => setConfirm(null)}>
          <ModalCard className="w-[420px] p-5 space-y-3">
            <div className="flex items-center gap-3">
              <HistoryIcon color="var(--t-status-warning)" />
              <h2 className="text-sm font-semibold text-(--t-text-bright)">{t("shared.vaultHistory.confirmTitle", when)}</h2>
            </div>
            <ul className="text-xs text-(--t-text-muted) space-y-1 pl-11">
              {CONFIRM_LINES.filter(([kind]) => confirm[kind] > 0).map(([kind, key]) => (
                <li key={kind}>{t(`shared.vaultHistory.${key}`, { count: confirm[kind] })}</li>
              ))}
            </ul>
            <p className="text-xs text-(--t-text-dim) pl-11">{t("shared.vaultHistory.confirmBody")}</p>
            <div className="flex justify-end gap-2 pt-1">
              <DialogButton tone="secondary" compact onClick={() => setConfirm(null)}>{t("shared.vaultHistory.cancel")}</DialogButton>
              <DialogButton tone="primary" compact disabled={h.busy} onClick={() => void confirmRestoreAll()}>
                {h.busy && <Icon icon="lucide:loader-circle" width={12} className="inline mr-1 -mt-0.5 animate-spin" />}
                {t("shared.vaultHistory.restore")}
              </DialogButton>
            </div>
          </ModalCard>
        </Modal>
      )}
    </>
  );
}
