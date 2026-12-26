import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { DialogButton } from "@/components/shared/AdaptiveDialog";
import { ProBadge } from "@/components/shared/ProBadge";
import { closeVaultHistory, useVaultHistoryDialogStore } from "@/stores/vaultHistoryDialogStore";
import { useIsMobile } from "@/utils/platform";
import { useOverlayTransition } from "@/hooks/pageTransition";
import { changeDetail } from "./presentation";
import { HistoryIcon, HistoryStatus, listedChanges, useVaultHistoryScreen, useVaultName, VaultRestoreConfirm } from "./VaultHistoryShared";
import { VaultHistoryMobile } from "./VaultHistoryMobile";
import { VaultTimeline } from "./VaultTimeline";
import { VaultChangeRow } from "./VaultChangeRow";
import { VaultCompareTable } from "./VaultCompareTable";

/** Mounted once in App; opened with `openVaultHistory()`. */
export function VaultHistoryDialog() {
  const open = useVaultHistoryDialogStore((s) => s.open);
  const isMobile = useIsMobile();
  const overlay = useOverlayTransition(isMobile && open);
  if (isMobile) return overlay.mounted ? <VaultHistoryMobile open={open} overlayRef={overlay.ref} /> : null;
  return open ? <DesktopVaultHistory /> : null;
}

function DesktopVaultHistory() {
  const { t } = useTranslation();
  const s = useVaultHistoryScreen();
  const { h, when } = s;
  const vaultName = useVaultName();
  const [expanded, setExpanded] = useState<string | null>(null);

  // During render, not in an effect: an effect can run after a click on Compare and undo it.
  const [expandedFor, setExpandedFor] = useState(h.selectedId);
  if (expandedFor !== h.selectedId) {
    setExpandedFor(h.selectedId);
    setExpanded(null);
  }

  const body = () => {
    const listed = listedChanges(h);
    if (!listed || !when) return <HistoryStatus h={h} />;
    return (
      <>
        <p className="text-xs text-(--t-text-dim) mb-2">{t("shared.vaultHistory.changesSince", { count: listed.changes.length, ...when })}</p>
        <div className="space-y-1.5">
          {listed.changes.map((c) => {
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
                  thenSecrets={listed.then.secrets}
                  nowSecrets={listed.now.secrets}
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
            <p className="text-2xs text-(--t-text-dim) flex-1">{t("shared.vaultHistory.footer")}</p>
            <DialogButton tone="primary" compact disabled={!s.canRestoreAll} onClick={() => void s.askRestoreAll()}>
              {t("shared.vaultHistory.restoreAll")}
            </DialogButton>
          </div>
        </ModalCard>
      </Modal>
      {s.confirm && when && (
        <VaultRestoreConfirm counts={s.confirm} when={when} busy={h.busy} onCancel={s.cancelConfirm} onConfirm={() => void s.confirmRestoreAll()} />
      )}
    </>
  );
}
