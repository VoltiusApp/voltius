import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { convertVaultToTeam } from "@/services/vaultConvert";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { UpgradeToTeamsCTA } from "@/components/members/panels/MembersCTA";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { whenWritable } from "@/services/previewGuard";

interface Props {
  vaultId: string;
  vaultName: string;
  onCancel?: () => void;
  onConverted: (teamId: string) => void;
  /** Renders as plain content sized for a small anchored popover instead of a
   *  centered `Modal` — for the header's share popover, which is already its
   *  own floating surface and shouldn't jump out to a full-screen takeover. */
  inline?: boolean;
}

const COSTS: { icon: string; color: string; key: string }[] = [
  { icon: "lucide:triangle-alert", color: "var(--t-status-warning)", key: "members.convert.offlineWarning" },
  { icon: "lucide:key-round", color: "var(--t-text-dim)", key: "members.convert.keyCustody" },
  { icon: "lucide:arrow-right", color: "var(--t-text-dim)", key: "members.convert.change" },
];

export function ConvertToTeamGate({ vaultId, vaultName, onCancel, onConverted, inline = false }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const ownsTeamsPlan = useSubscriptionStore((s) => s.ownsTeamsPlan);

  const go = whenWritable(async () => {
    if (busy || !ownsTeamsPlan) return;
    setBusy(true);
    try {
      onConverted(await convertVaultToTeam(vaultId, vaultName));
    } catch {
      // runTeamAction already showed a named error toast.
      setBusy(false);
    }
  });

  const content = !ownsTeamsPlan ? <UpgradeToTeamsCTA compact /> : (
    <>
      <div className="flex items-center gap-3">
        <div
          className={`rounded-lg flex items-center justify-center shrink-0 ${inline ? "w-7 h-7" : "w-8 h-8"}`}
          style={{ background: "color-mix(in srgb, var(--t-accent) 15%, transparent)" }}
        >
          <Icon icon="lucide:users-round" width={inline ? 14 : 16} className="text-(--t-accent)" />
        </div>
        <h2 className={`font-semibold text-(--t-text-bright) ${inline ? "text-xs" : "text-sm"}`}>
          {t("members.convert.title", { vault: vaultName })}
        </h2>
      </div>

      <p className={inline ? "text-xs text-(--t-text-secondary)" : "text-sm text-(--t-text-secondary)"}>
        {t("members.convert.body")}
      </p>

      <ul className="flex flex-col gap-2">
        {COSTS.map(({ icon, color, key }) => (
          <li key={key} className={`flex items-start gap-2 text-(--t-text-secondary) ${inline ? "text-[10.5px]" : "text-xs"}`}>
            <Icon icon={icon} width={13} style={{ color, flexShrink: 0, marginTop: 1 }} />
            <span>{t(key)}</span>
          </li>
        ))}
      </ul>

      <div className="flex gap-2 justify-end">
        {onCancel && (
          <button
            onClick={onCancel}
            disabled={busy}
            className={`btn btn-secondary rounded-lg font-medium ${inline ? "flex-1 px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"}`}
          >
            {t("members.convert.cancel")}
          </button>
        )}
        <button
          onClick={() => void go()}
          disabled={busy}
          className={`btn rounded-lg font-medium ${inline ? "flex-1 px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"}`}
          style={{ background: "var(--t-accent)", color: "var(--t-on-accent, #fff)" }}
        >
          {t("members.convert.confirm")}
        </button>
      </div>
    </>
  );

  if (inline) {
    return <div className="flex flex-col gap-3">{content}</div>;
  }

  return (
    <Modal onClose={() => onCancel?.()} onEnter={() => void go()}>
      <ModalCard className="p-6 flex flex-col gap-4 min-w-[21.333rem] max-w-[35rem]">
        {content}
      </ModalCard>
    </Modal>
  );
}
