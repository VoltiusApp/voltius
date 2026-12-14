import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DeletedItem } from "@/services/vaultHistory/recentlyDeleted";
import { DialogButton } from "@/components/shared/AdaptiveDialog";
import { ChangeRowFrame } from "@/components/vaultHistory/VaultChangeRow";
import { changeDetail, versionTime } from "@/components/vaultHistory/presentation";

const T = "shared.recentlyDeleted";

export function recoverLabel(t: TFunction, item: DeletedItem): string {
  const [first, ...rest] = item.dependencies;
  if (!first) return t("shared.vaultHistory.recover");
  if (!rest.length) return t(`${T}.recoverWith`, { what: t(`${T}.what.${first.type}`) });
  return t(`${T}.recoverWithCount`, { count: item.dependencies.length });
}

export function alsoBringsBack(t: TFunction, item: DeletedItem): string | null {
  if (!item.dependencies.length) return null;
  const items = item.dependencies.map((d) => `${t(`${T}.what.${d.type}`)} “${d.name}”`).join(", ");
  return t(`${T}.alsoBringsBack`, { items });
}

export function recoverBlockedReason(t: TFunction, item: DeletedItem): string | null {
  return item.missingSecret ? t(`${T}.missingSecret`) : null;
}

export function DeletedItemRow({ item, vaultName, busy, onRecover, onErase }: {
  item: DeletedItem;
  vaultName: string | null;
  busy: boolean;
  onRecover: () => void;
  onErase: () => void;
}) {
  const { t } = useTranslation();
  const note = alsoBringsBack(t, item);
  return (
    <ChangeRowFrame
      change={item}
      detail={changeDetail(t, item, vaultName)}
      note={note && (
        <p className="mt-0.5 flex items-center gap-1 text-[11px] text-(--t-accent) truncate">
          <Icon icon="lucide:link" width={11} className="shrink-0" />
          {note}
        </p>
      )}
      actions={(
        <>
          <span className="text-[11px] text-(--t-text-dim) tabular-nums">{versionTime(item.deletedAt)}</span>
          <button
            type="button"
            className="vt-icon-btn p-1.5 rounded-md text-(--t-text-dim) hover:text-(--t-status-error) disabled:opacity-50"
            aria-label={t(`${T}.erase`)}
            title={t(`${T}.erase`)}
            disabled={busy}
            onClick={onErase}
          >
            <Icon icon="lucide:trash-2" width={14} />
          </button>
          <DialogButton tone="secondary" compact disabled={busy} disabledReason={recoverBlockedReason(t, item)} onClick={onRecover}>
            <Icon icon="lucide:undo-2" width={12} className="inline mr-1 -mt-0.5" />
            {recoverLabel(t, item)}
          </DialogButton>
        </>
      )}
    />
  );
}
