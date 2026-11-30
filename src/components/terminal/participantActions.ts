import { useTranslation } from "react-i18next";
import { useTeamSessionStore, type MultiplayerSessionState, type Participant } from "@/stores/teamSessionStore";
import { writeClipboard } from "@/utils/clipboard";
import { appToast } from "@/services/appToast";

export type ParticipantActionSlug = "give-control" | "take-back-control" | "hand-back-control" | "copy-handle" | "remove";

export interface ParticipantAction {
  slug: ParticipantActionSlug;
  icon: string;
  label: string;
  danger?: boolean;
  disabledReason?: string;
  run: () => void;
}

interface ParticipantOps {
  grant: (userId: string) => void;
  revoke: () => void;
  release: () => void;
  remove: (userId: string) => void;
  copyHandle: (handle: string) => void;
}

type ParticipantState = Pick<MultiplayerSessionState, "role" | "myUserId" | "controlHolder" | "ended">;

export const isControlAction = (a: ParticipantAction): boolean => a.slug !== "copy-handle" && a.slug !== "remove";

/** What `person`'s avatar offers; asking for control and revoking it also stay on the bar's own buttons. */
export function participantActions(
  mp: ParticipantState,
  person: Participant,
  ops: ParticipantOps,
  t: (key: string) => string,
): ParticipantAction[] {
  const label = (key: string) => t(`terminal.multiplayerBar.${key}`);
  const userId = person.user_id;
  const copy: ParticipantAction[] = person.handle
    ? [{ slug: "copy-handle", icon: "lucide:at-sign", label: label("copyHandle"), run: () => ops.copyHandle(person.handle) }]
    : [];
  if (mp.ended) return copy;

  const isHost = mp.role === "host";
  const holds = userId === mp.controlHolder;
  if (userId === mp.myUserId) {
    const handBack: ParticipantAction = {
      slug: "hand-back-control", icon: "lucide:pencil-off", label: label("handBackControl"), run: ops.release,
    };
    return [...(!isHost && holds ? [handBack] : []), ...copy];
  }

  const hostOnly = isHost ? {} : { disabledReason: label("hostOnly"), run: () => {} };
  const control: ParticipantAction[] = holds
    ? isHost ? [{ slug: "take-back-control", icon: "lucide:pencil-off", label: label("takeBackControl"), run: ops.revoke }] : []
    : [{ slug: "give-control", icon: "lucide:pencil", label: label("giveControl"), run: () => ops.grant(userId), ...hostOnly }];
  const remove: ParticipantAction = {
    slug: "remove", icon: "lucide:user-x", label: label("removeFromSession"), danger: true,
    run: () => ops.remove(userId), ...hostOnly,
  };
  return [...control, ...copy, remove];
}

export function useParticipantActions(localSessionId: string): (person: Participant) => ParticipantAction[] {
  const { t } = useTranslation();
  const mp = useTeamSessionStore((s) => s.connections[localSessionId]);
  const grantControl = useTeamSessionStore((s) => s.grantControl);
  const revokeControl = useTeamSessionStore((s) => s.revokeControl);
  const releaseControl = useTeamSessionStore((s) => s.releaseControl);
  const removeParticipant = useTeamSessionStore((s) => s.removeParticipant);
  const ops: ParticipantOps = {
    grant: (userId) => grantControl(localSessionId, userId),
    revoke: () => revokeControl(localSessionId),
    release: () => releaseControl(localSessionId),
    remove: (userId) => removeParticipant(localSessionId, userId),
    copyHandle: (handle) => {
      writeClipboard(`@${handle}`)
        .then(() => appToast("success", t("terminal.multiplayerBar.handleCopied", { handle: `@${handle}` })))
        .catch(() => {});
    },
  };
  return (person) => (mp ? participantActions(mp, person, ops, t) : []);
}
