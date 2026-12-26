import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { AuthPromptEvent } from "@/services/authPrompt";
import { DecisionPanel } from "./DecisionPanel";
import { useAskingHost } from "./hooks";

/** The SSH agent signs only once the user touched a key, typed a PIN or confirmed, all outside Voltius. */
export function AgentWaitPanel({ event, onCancel }: { event: AuthPromptEvent; onCancel: () => void }) {
  const { t } = useTranslation();
  const asker = useAskingHost(event.hop);
  return (
    <DecisionPanel
      tone="secure"
      icon={<Icon icon="lucide:shield-check" width={14} className="text-(--t-text-dim) shrink-0" />}
      title={t("terminal.overlay.agentWait.title")}
      description={t("terminal.overlay.agentWait.description")}
      actions={[{ label: t("common.action.cancel"), variant: "ghost", dismisses: true, onClick: onCancel }]}
    >
      <p role="status" className="text-xs text-(--t-text-dim)">{asker}</p>
    </DecisionPanel>
  );
}
