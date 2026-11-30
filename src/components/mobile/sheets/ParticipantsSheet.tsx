import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import BottomSheet from "./BottomSheet";
import { PresenceAvatar } from "@/components/shared/PresenceAvatar";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { useControlActions } from "@/components/terminal/participantActions";
import { avatarLabel, usePeerResolver } from "@/services/peerName";
import { useTeamSessionStore } from "@/stores/teamSessionStore";

/** Everyone in a shared session, each with the control action the bar's avatars offer on desktop. */
export default function ParticipantsSheet({ localSessionId, onClose }: { localSessionId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const peer = usePeerResolver();
  const mp = useTeamSessionStore((s) => s.connections[localSessionId]);
  const controlFor = useControlActions(localSessionId);
  if (!mp) return null;

  return (
    <BottomSheet title={t("terminal.multiplayerBar.people")} onClose={onClose}>
      {mp.participants.map((p) => {
        const who = peer(p.user_id, { fallbackHandle: p.handle });
        const holds = p.user_id === mp.controlHolder;
        const action = controlFor(p.user_id);
        return (
          <div key={p.user_id} data-participant-row={p.user_id} className="flex items-center gap-3 px-3 py-2.5">
            <PresenceAvatar handle={avatarLabel(who)} size={32} hasControl={holds} />
            <span className="flex-1 min-w-0 flex flex-col">
              <span className="text-sm font-medium truncate text-(--t-text-primary)">
                {who.primary}
                {p.user_id === mp.myUserId && (
                  <span className="font-normal text-(--t-text-dim)"> · {t("terminal.multiplayerBar.you")}</span>
                )}
              </span>
              {holds && <span className="text-xs text-(--t-text-dim)">{t("shared.presence.hasControl")}</span>}
            </span>
            {action && (
              <button
                data-participant-action={action.slug}
                className="shrink-0 h-9 px-3 rounded-lg flex items-center gap-1.5 text-[13px] border border-(--t-border) bg-(--t-bg-elevated) text-(--t-text-secondary) aria-disabled:opacity-50"
                {...greyedTapProps(action.disabledReason, () => {
                  action.run();
                  onClose();
                })}
              >
                <Icon icon={action.icon} width={15} />
                {action.label}
              </button>
            )}
          </div>
        );
      })}
    </BottomSheet>
  );
}
