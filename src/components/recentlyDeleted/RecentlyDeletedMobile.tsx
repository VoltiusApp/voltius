import type { RefObject } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import MobileSectionHeading from "@/components/mobile/MobileSectionHeading";
import { SAFE_AREA_PADDING } from "@/components/mobile/safeArea";
import { ProBadge } from "@/components/shared/ProBadge";
import { reasonTitle } from "@/components/shared/greyed";
import { TypeTile } from "@/components/vaultHistory/VaultChangeRow";
import { versionTime } from "@/components/vaultHistory/presentation";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { closeRecentlyDeleted } from "@/stores/recentlyDeletedDialogStore";
import { alsoBringsBack, recoverBlockedReason, recoverLabel } from "./DeletedItemRow";
import { DeletedStatus, useRecentlyDeleted, useVaultHistoryLink, type DeletedRow } from "./useRecentlyDeleted";

const T = "shared.recentlyDeleted";

/** Full-screen list; kept mounted while `open` goes false so the overlay can slide out. */
export function RecentlyDeletedMobile({ open, overlayRef }: { open: boolean; overlayRef: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation();
  const s = useRecentlyDeleted();
  const history = useVaultHistoryLink();
  useBackInterceptor(open, closeRecentlyDeleted, () =>
    overlayRef.current ? { el: overlayRef.current, kind: "page", handoff: true } : null);

  return (
    <div ref={overlayRef} className="fixed inset-0 z-50 flex flex-col bg-(--t-bg-base)" style={SAFE_AREA_PADDING}>
      <MobileScreenHeader title={t(`${T}.title`)} subtitle={t(`${T}.subtitle`)} onBack={closeRecentlyDeleted} />
      <div className="flex-1 overflow-auto">
        {s.days.map((day) => (
          <section key={day.key}>
            <MobileSectionHeading label={day.label} />
            {day.rows.map((row) => (
              <MobileDeletedRow
                key={`${row.item.file}:${row.item.id}`}
                row={row}
                busy={s.busy}
                onRecover={() => void s.recover(row.item)}
                onErase={() => s.askErase(row.item)}
              />
            ))}
          </section>
        ))}
        <DeletedStatus s={s} large />
      </div>
      <div className="shrink-0 mx-4 mb-4 mt-2 px-3.5 py-3 rounded-xl bg-(--t-bg-card) flex items-center gap-2.5">
        <Icon icon="lucide:history" width={16} className="text-(--t-text-dim) shrink-0" />
        <p className="flex-1 text-[13px] text-(--t-text-dim)">{t(`${T}.footer`)}</p>
        {!history.isPro && <ProBadge />}
        <button
          type="button"
          onClick={history.open}
          disabled={!!history.disabledReason}
          {...reasonTitle(history.disabledReason)}
          className="min-h-11 px-1 text-[13px] font-medium text-(--t-accent) disabled:opacity-50"
        >
          {t(`${T}.openHistory`)}
        </button>
      </div>
      {s.eraseConfirm}
    </div>
  );
}

function MobileDeletedRow({ row, busy, onRecover, onErase }: { row: DeletedRow; busy: boolean; onRecover: () => void; onErase: () => void }) {
  const { t } = useTranslation();
  const { item, detail } = row;
  const note = alsoBringsBack(t, item);
  const reason = recoverBlockedReason(t, item);
  return (
    <div className="flex items-center gap-3 min-h-[72px] pl-4 pr-1 py-2">
      <TypeTile change={item} size={40} />
      <div className="flex-1 min-w-0">
        <p className="text-base font-medium text-(--t-text-primary) truncate">{item.name}</p>
        <p className="text-sm text-(--t-text-dim) truncate">{detail} · {versionTime(item.deletedAt)}</p>
        {note && <p className="mt-0.5 text-xs text-(--t-accent) truncate">{note}</p>}
      </div>
      <button
        type="button"
        aria-label={t(`${T}.erase`)}
        disabled={busy}
        onClick={onErase}
        className="vt-icon-btn text-(--t-text-dim) disabled:opacity-50"
      >
        <Icon icon="lucide:trash-2" width={18} />
      </button>
      <button
        type="button"
        disabled={busy || !!reason}
        {...reasonTitle(reason)}
        onClick={onRecover}
        className="min-h-11 px-2 text-[15px] font-medium text-(--t-accent) disabled:opacity-50"
      >
        {recoverLabel(t, item)}
      </button>
    </div>
  );
}
