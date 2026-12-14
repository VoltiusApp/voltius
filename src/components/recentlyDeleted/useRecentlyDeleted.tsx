import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { ProBadge } from "@/components/shared/ProBadge";
import { reasonTitle } from "@/components/shared/greyed";
import { appToast } from "@/services/appToast";
import { readLocalState } from "@/services/sync";
import { eraseDeleted, listRecentlyDeleted, recoverDeleted, type DeletedItem } from "@/services/vaultHistory/recentlyDeleted";
import { useHistoryStore } from "@/stores/historyStore";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { openVaultHistory } from "@/stores/vaultHistoryDialogStore";
import { isPersonalVaultId } from "@/components/vaultHistory/useVaultHistory";
import { useVaultName } from "@/components/vaultHistory/VaultHistoryShared";
import { changeDetail, localDayKey, versionDayLabel } from "@/components/vaultHistory/presentation";
import { closeRecentlyDeleted, RECENTLY_DELETED_ICON } from "@/stores/recentlyDeletedDialogStore";

const T = "shared.recentlyDeleted";
const H = "shared.vaultHistory";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface DeletedRow {
  item: DeletedItem;
  detail: string;
  vaultName: string | null;
}

export interface DeletedDay {
  key: string;
  label: string;
  rows: DeletedRow[];
}

/** This device's deleted items by day, with recover and erase; both layouts render from it. */
export function useRecentlyDeleted() {
  const { t } = useTranslation();
  const vaultName = useVaultName();
  const [items, setItems] = useState<DeletedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [erasing, setErasing] = useState<DeletedItem | null>(null);

  const reload = useCallback(async () => {
    try {
      setItems(listRecentlyDeleted(await readLocalState(), { now: new Date(), isPersonalVault: isPersonalVaultId }));
      setError(null);
    } catch (e) {
      setError(i18n.t(`${T}.loadFailed`, { error: message(e) }));
    }
  }, []);

  useEffect(() => void reload(), [reload]);

  const act = async (work: () => Promise<void>, onDone: () => void, failed: string, name: string) => {
    setBusy(true);
    try {
      await work();
      onDone();
    } catch (e) {
      appToast("error", i18n.t(failed, { name, error: message(e) }));
    } finally {
      await reload();
      setBusy(false);
    }
  };

  const recover = (item: DeletedItem) => act(
    () => recoverDeleted(item, i18n.t(`${H}.undoLabel`, { name: item.name })),
    () => appToast("success", i18n.t(`${H}.recovered`, { name: item.name }), {
      action: {
        label: i18n.t(`${H}.undo`),
        onClick: async () => {
          await useHistoryStore.getState().undo();
          await reload();
        },
      },
    }),
    `${H}.recoverFailed`,
    item.name,
  );

  const confirmErase = async () => {
    const item = erasing;
    if (!item) return;
    await act(
      () => eraseDeleted([item.id]),
      () => appToast("success", i18n.t(`${T}.erased`, { name: item.name })),
      `${T}.eraseFailed`,
      item.name,
    );
    setErasing(null);
  };

  const days = useMemo<DeletedDay[]>(() => {
    const q = query.trim().toLowerCase();
    const out = new Map<string, DeletedDay>();
    for (const item of items ?? []) {
      const row = { item, detail: changeDetail(t, item, vaultName(item.vaultId)), vaultName: vaultName(item.vaultId) };
      if (q && !`${item.name}\n${row.detail}`.toLowerCase().includes(q)) continue;
      const key = localDayKey(new Date(item.deletedAt));
      const day = out.get(key) ?? { key, label: versionDayLabel(t, item.deletedAt), rows: [] };
      day.rows.push(row);
      out.set(key, day);
    }
    return [...out.values()];
  }, [items, query, t, vaultName]);

  const eraseConfirm = erasing && (
    <ConfirmModal
      title={t(`${T}.eraseTitle`, { name: erasing.name })}
      message={t(`${T}.eraseBody`)}
      confirmLabel={t(`${T}.erase`)}
      icon="lucide:trash-2"
      busy={busy}
      onCancel={() => setErasing(null)}
      onConfirm={() => void confirmErase()}
    />
  );

  return { items, error, query, setQuery, busy, days, recover, askErase: setErasing, eraseConfirm };
}

export type RecentlyDeletedState = ReturnType<typeof useRecentlyDeleted>;

/** The footer's way to vault history: greyed out with the reason on a local-only vault. */
export function VaultHistoryLink({ className }: { className: string }) {
  const { t } = useTranslation();
  const isPro = useSubscriptionStore((s) => s.isPro);
  const cloud = useSubscriptionStore((s) => s.accountMode === "server");
  const reason = cloud ? null : t("omni.commands.vaultHistoryNeedsCloud");
  const open = () => {
    closeRecentlyDeleted();
    openVaultHistory();
  };
  return (
    <>
      {!isPro && <ProBadge />}
      <button type="button" onClick={open} disabled={!!reason} {...reasonTitle(reason)} className={className}>
        {t(`${T}.openHistory`)}
      </button>
    </>
  );
}

/** What shows instead of the list: an error, the empty state, or no filter match. */
export function DeletedStatus({ s, large }: { s: RecentlyDeletedState; large?: boolean }) {
  const { t } = useTranslation();
  if (s.error) return <p className="text-xs text-(--t-text-dim) py-6 text-center">{s.error}</p>;
  if (!s.items) return null;
  if (s.items.length && !s.days.length) {
    return <p className="text-xs text-(--t-text-dim) py-6 text-center">{t(`${T}.noMatch`, { query: s.query.trim() })}</p>;
  }
  if (s.items.length) return null;
  return (
    <div className="flex flex-col items-center gap-2 py-12 px-5 text-center">
      <span className="w-11 h-11 rounded-xl flex items-center justify-center bg-(--t-bg-card)">
        <Icon icon={RECENTLY_DELETED_ICON} width={20} className="text-(--t-text-dim)" />
      </span>
      <p className={`mt-1.5 text-(--t-text-primary) ${large ? "text-base" : "text-sm"}`}>{t(`${T}.empty`)}</p>
      <p className={`max-w-sm text-(--t-text-dim) ${large ? "text-sm" : "text-xs"}`}>{t(`${T}.emptySub`)}</p>
    </div>
  );
}
