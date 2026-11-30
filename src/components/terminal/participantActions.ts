import { useTranslation } from "react-i18next";
import { useTeamSessionStore, type MultiplayerSessionState } from "@/stores/teamSessionStore";

export interface ControlAction {
  slug: "give-control" | "take-back-control";
  icon: string;
  label: string;
  disabledReason?: string;
  run: () => void;
}

interface ControlOps {
  grant: (userId: string) => void;
  revoke: () => void;
}

type ControlState = Pick<MultiplayerSessionState, "role" | "myUserId" | "controlHolder" | "ended">;

/** What a click on `userId`'s avatar offers; asking for control and revoking it stay on the bar's own buttons. */
export function controlActionFor(
  mp: ControlState,
  userId: string,
  ops: ControlOps,
  t: (key: string) => string,
): ControlAction | null {
  if (mp.ended) return null;
  const label = (key: string) => t(`terminal.multiplayerBar.${key}`);
  const isHost = mp.role === "host";
  const holds = userId === mp.controlHolder;
  const takeBack: ControlAction = {
    slug: "take-back-control", icon: "lucide:pencil-off", label: label("takeBackControl"), run: ops.revoke,
  };
  const give: ControlAction = {
    slug: "give-control", icon: "lucide:pencil", label: label("giveControl"), run: () => ops.grant(userId),
  };
  if (userId === mp.myUserId) return null;
  if (holds) return isHost ? takeBack : null;
  return isHost ? give : { ...give, disabledReason: label("hostOnly"), run: () => {} };
}

export function useControlActions(localSessionId: string): (userId: string) => ControlAction | null {
  const { t } = useTranslation();
  const mp = useTeamSessionStore((s) => s.connections[localSessionId]);
  const grantControl = useTeamSessionStore((s) => s.grantControl);
  const revokeControl = useTeamSessionStore((s) => s.revokeControl);
  const ops: ControlOps = {
    grant: (userId) => grantControl(localSessionId, userId),
    revoke: () => revokeControl(localSessionId),
  };
  return (userId) => (mp ? controlActionFor(mp, userId, ops, t) : null);
}
