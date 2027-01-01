import { Icon } from "@iconify/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { DropdownMenuItem } from "@/components/shared/DropdownMenuItem";
import { serverAllowed } from "@/services/policy/serverPolicy";
import { keepRecoveryKeyFirst } from "@/services/recoveryKeyMemory";
import { removeSavedAccount, type SavedAccount } from "@/services/savedAccounts";
import { instanceLabel } from "@/utils/serverInstance";

/**
 * An account on the official cloud keeps the plain user icon; a self-hosted one
 * is drawn as what it is, so two accounts sharing an email still read apart.
 */
export const accountIcon = (instance: string | null) => (instance ? "lucide:server" : "lucide:circle-user");

export function SavedAccountItem({ account, onSelect, onRemove, loading }: {
  account: SavedAccount;
  onSelect: () => void;
  onRemove: (e: React.MouseEvent) => void;
  loading?: boolean;
}) {
  const { t } = useTranslation();
  const instance = instanceLabel(account.server_url);
  const blocked = !serverAllowed(account.server_url);
  return (
    <DropdownMenuItem
      icon={accountIcon(instance)}
      iconSize={16}
      label={account.email ?? t("layout.sidebarAccount.localAccountFallback")}
      sublabel={blocked ? t("common.policy.managed") : instance ?? (account.mode === "server" ? t("layout.sidebarAccount.savedAccountCloud") : t("layout.sidebarAccount.savedAccountLocal"))}
      title={instance ? account.server_url ?? undefined : undefined}
      disabled={blocked}
      loading={loading}
      onClick={onSelect}
      trailing={
        <button
          type="button"
          title={t("layout.sidebarAccount.removeSavedAccount")}
          aria-label={t("layout.sidebarAccount.removeSavedAccount")}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 p-0.5 rounded-sm transition-opacity text-(--t-text-dim) hover:text-(--t-status-error)"
          onClick={onRemove}
        >
          <Icon icon="lucide:x" width={12} />
        </button>
      }
    />
  );
}

export function useSavedAccountRemoval(onRemoved: (account_id: string) => void) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<SavedAccount | null>(null);

  const remove = async (account: SavedAccount) => {
    setPending(null);
    if (!(await keepRecoveryKeyFirst(account))) return;
    await removeSavedAccount(account.account_id);
    onRemoved(account.account_id);
  };

  const removeModal = pending && (
    <ConfirmModal
      title={t("layout.sidebarAccount.removeTitle")}
      message={t("layout.sidebarAccount.removeMessage", {
        account: pending.email ?? t("layout.sidebarAccount.localAccountFallback"),
      })}
      confirmLabel={t("layout.sidebarAccount.removeConfirm")}
      onConfirm={() => void remove(pending)}
      onCancel={() => setPending(null)}
    />
  );

  return { requestRemove: setPending, removeModal };
}
