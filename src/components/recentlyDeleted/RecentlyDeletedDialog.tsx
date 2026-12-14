import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { ProBadge } from "@/components/shared/ProBadge";
import { reasonTitle } from "@/components/shared/greyed";
import { HistoryIcon } from "@/components/vaultHistory/VaultHistoryShared";
import { useOverlayTransition } from "@/hooks/pageTransition";
import { closeRecentlyDeleted, RECENTLY_DELETED_ICON, useRecentlyDeletedDialogStore } from "@/stores/recentlyDeletedDialogStore";
import { useIsMobile } from "@/utils/platform";
import { DeletedItemRow } from "./DeletedItemRow";
import { RecentlyDeletedMobile } from "./RecentlyDeletedMobile";
import { DeletedStatus, useRecentlyDeleted, useVaultHistoryLink } from "./useRecentlyDeleted";

const T = "shared.recentlyDeleted";

/** Mounted once in App; opened with `openRecentlyDeleted()`. */
export function RecentlyDeletedDialog() {
  const open = useRecentlyDeletedDialogStore((s) => s.open);
  const isMobile = useIsMobile();
  const overlay = useOverlayTransition(isMobile && open);
  if (isMobile) return overlay.mounted ? <RecentlyDeletedMobile open={open} overlayRef={overlay.ref} /> : null;
  return open ? <DesktopRecentlyDeleted /> : null;
}

function DesktopRecentlyDeleted() {
  const { t } = useTranslation();
  const s = useRecentlyDeleted();
  const history = useVaultHistoryLink();
  return (
    <>
      <Modal onClose={closeRecentlyDeleted}>
        <ModalCard solid className="w-[min(780px,calc(100vw-2rem))] max-h-[86vh] flex flex-col overflow-hidden">
          <div className="flex items-center gap-3 px-5 py-4 border-b border-(--t-border)">
            <HistoryIcon color="var(--t-accent)" icon={RECENTLY_DELETED_ICON} />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-(--t-text-bright)">{t(`${T}.title`)}</h2>
              <p className="text-xs text-(--t-text-dim)">{t(`${T}.subtitle`)}</p>
            </div>
            <button onClick={closeRecentlyDeleted} aria-label={t("shared.vaultHistory.close")} className="vt-icon-btn text-(--t-text-dim) hover:text-(--t-text-primary)">
              <Icon icon="lucide:x" width={16} />
            </button>
          </div>

          <div className="flex-1 overflow-auto px-5 py-4 space-y-3.5">
            {!!s.items?.length && (
              <div className="flex items-center gap-2.5">
                <label className="flex-1 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-(--t-bg-input) border border-(--t-border) text-(--t-text-dim)">
                  <Icon icon="lucide:search" width={14} />
                  <input
                    autoFocus
                    value={s.query}
                    onChange={(e) => s.setQuery(e.target.value)}
                    placeholder={t(`${T}.filter`)}
                    aria-label={t(`${T}.filterLabel`)}
                    className="flex-1 bg-transparent outline-none text-sm text-(--t-text-primary)"
                  />
                </label>
                <span className="text-xs text-(--t-text-dim)">{t(`${T}.count`, { count: s.items.length })}</span>
              </div>
            )}
            {s.days.map((day) => (
              <section key={day.key} className="space-y-1.5">
                <h3 className="text-xs font-medium text-(--t-text-secondary)">{day.label}</h3>
                {day.rows.map(({ item, vaultName }) => (
                  <DeletedItemRow
                    key={`${item.file}:${item.id}`}
                    item={item}
                    vaultName={vaultName}
                    busy={s.busy}
                    onRecover={() => void s.recover(item)}
                    onErase={() => s.askErase(item)}
                  />
                ))}
              </section>
            ))}
            <DeletedStatus s={s} />
          </div>

          <div className="flex items-center gap-2.5 px-5 py-3 border-t border-(--t-border) bg-(--t-bg-elevated)">
            <Icon icon="lucide:history" width={14} className="text-(--t-text-dim) shrink-0" />
            <p className="text-[11px] text-(--t-text-dim) flex-1">{t(`${T}.footer`)}</p>
            {!history.isPro && <ProBadge />}
            <button
              type="button"
              onClick={history.open}
              disabled={!!history.disabledReason}
              {...reasonTitle(history.disabledReason)}
              className="text-xs text-(--t-accent) hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
            >
              {t(`${T}.openHistory`)}
            </button>
          </div>
        </ModalCard>
      </Modal>
      {s.eraseConfirm}
    </>
  );
}
