import { useState } from "react";
import { useTranslation } from "react-i18next";
import BottomSheet from "./BottomSheet";
import { useKnownHostStore } from "@/stores/knownHostStore";
import { useVaultStore } from "@/stores/vaultStore";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { writeClipboard } from "@/utils/clipboard";
import type { KnownHost } from "@/types";
import { SheetActionRow, type SheetAction } from "./SheetActionRow";
import { previewGuarded } from "./previewGuardedActions";
import { hostAndPort } from "@/utils/connectionType";

type Mode = "menu" | "confirm-delete" | "move" | "copy";

const Row = ({ it }: { it: SheetAction }) => <SheetActionRow attr="knownhost-action" it={it} />;

export default function KnownHostActionsSheet({ host, onClose }: { host: KnownHost; onClose: () => void }) {
  const { t } = useTranslation();
  const removeKnownHost = useKnownHostStore((s) => s.removeKnownHost);
  const moveKnownHostVault = useKnownHostStore((s) => s.moveKnownHostVault);
  const copyKnownHostVault = useKnownHostStore((s) => s.copyKnownHostVault);
  const vaults = useVaultStore((s) => s.vaults);
  const [mode, setMode] = useState<Mode>("menu");

  const currentVaultId = host.vault_id ?? "personal";
  const otherVaults = vaults.filter((v) => v.id !== currentVaultId);

  const displayName = host.name ?? hostAndPort(host);

  if (mode === "confirm-delete") {
    return (
      <BottomSheet title={t("mobile.sheets.knownHostActions.deleteTitle")} onClose={onClose}>
        <div className="px-3 pt-1 pb-2 text-sm text-(--t-text-dim)">
          {t("mobile.sheets.knownHostActions.deleteBody")}
        </div>
        <Row it={{ icon: "lucide:trash-2", label: t("common.action.delete"), danger: true, slug: "delete-confirm", onTap: () => { void removeKnownHost(host.id); onClose(); } }} />
        <Row it={{ icon: "lucide:x", label: t("common.action.cancel"), slug: "cancel", onTap: () => setMode("menu") }} />
      </BottomSheet>
    );
  }

  if (mode === "move") {
    return (
      <BottomSheet title={t("mobile.sheets.shared.moveToVault")} onClose={onClose}>
        {otherVaults.map((v) => (
          <Row key={v.id} it={{ icon: "lucide:vault", label: v.name, onTap: () => { void moveKnownHostVault(host.id, v.id); onClose(); } }} />
        ))}
        <Row it={{ icon: "lucide:arrow-left", label: t("mobile.sheets.shared.back"), slug: "back", onTap: () => setMode("menu") }} />
      </BottomSheet>
    );
  }

  if (mode === "copy") {
    return (
      <BottomSheet title={t("mobile.sheets.shared.copyToVault")} onClose={onClose}>
        {otherVaults.map((v) => (
          <Row key={v.id} it={{ icon: "lucide:vault", label: v.name, onTap: () => { void copyKnownHostVault(host.id, v.id); onClose(); } }} />
        ))}
        <Row it={{ icon: "lucide:arrow-left", label: t("mobile.sheets.shared.back"), slug: "back", onTap: () => setMode("menu") }} />
      </BottomSheet>
    );
  }

  const items: SheetAction[] = previewGuarded([
    {
      icon: "lucide:fingerprint-pattern",
      label: t("mobile.sheets.knownHostActions.copyFingerprint"),
      slug: "copy-fingerprint",
      reads: true,
      onTap: () => {
        void writeClipboard(host.fingerprint);
        useNotificationStore.getState().addToast({ source: APP_SOURCE, type: "toast", message: t("mobile.sheets.knownHostActions.copiedFingerprint"), severity: "success", duration: 2000 });
        onClose();
      },
    },
    ...(otherVaults.length > 0 ? [{ icon: "lucide:folder-input", label: t("mobile.sheets.shared.moveToVault"), slug: "move-to-vault", onTap: () => setMode("move") }] : []),
    ...(otherVaults.length > 0 ? [{ icon: "lucide:copy", label: t("mobile.sheets.shared.copyToVault"), slug: "copy-to-vault", onTap: () => setMode("copy") }] : []),
    { icon: "lucide:trash-2", label: t("common.action.delete"), danger: true, slug: "delete", onTap: () => setMode("confirm-delete") },
  ], undefined, onClose);

  return (
    <BottomSheet title={displayName} onClose={onClose}>
      {items.map((it) => <Row key={it.slug ?? it.label} it={it} />)}
    </BottomSheet>
  );
}
