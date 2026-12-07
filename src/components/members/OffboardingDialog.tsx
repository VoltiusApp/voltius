import { useState } from "react";
import { Icon } from "@iconify/react";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import type { TeamMember } from "@/services/teamService";
import { departConsequences, departMembers, type DepartMode } from "@/services/teamOffboarding";
import { memberLabel } from "@/services/memberLabel";

interface OffboardingDialogProps {
  members: TeamMember[];
  teamId: string;
  mode: DepartMode;
  onClose: () => void;
  onDone?: () => void;
}

/**
 * The one confirmation for every departure — detail panel, context menu, bulk
 * selection and leave. Before this, the bulk path removed people with no
 * confirmation at all while the single path was two-step.
 */
export function OffboardingDialog({ members, teamId, mode, onClose, onDone }: OffboardingDialogProps) {
  const [busy, setBusy] = useState(false);
  const consequences = departConsequences(mode, members.map((m) => memberLabel(m)));

  const confirm = async () => {
    setBusy(true);
    try {
      await departMembers(teamId, members, { mode, onDone });
    } catch {
      // runTeamAction's toast already reports the failure.
    } finally {
      setBusy(false);
      onClose();
    }
  };

  return (
    <ConfirmModal
      title={consequences.title}
      icon={mode === "leave" ? "lucide:log-out" : "lucide:user-minus"}
      confirmLabel={consequences.confirmLabel}
      onConfirm={() => void confirm()}
      onCancel={onClose}
      busy={busy}
      confirmOnEnter={false}
    >
      <ul className="space-y-2">
        {consequences.points.map((point) => (
          <li key={point} className="flex gap-2 text-xs text-(--t-text-secondary)">
            <Icon icon="lucide:minus" width={11} className="shrink-0 mt-0.5" />
            <span>{point}</span>
          </li>
        ))}
      </ul>
    </ConfirmModal>
  );
}
