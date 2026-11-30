import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import BottomSheet from "./BottomSheet";
import { SheetActionRow, type SheetAction } from "./SheetActionRow";
import { PresenceAvatar } from "@/components/shared/PresenceAvatar";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { isControlAction, useParticipantActions, type ParticipantAction } from "@/components/terminal/participantActions";
import { participantHeader } from "@/components/terminal/ParticipantMenu";
import { avatarLabel, usePeerResolver } from "@/services/peerName";
import { useTeamSessionStore } from "@/stores/teamSessionStore";

type View = { userId: string; confirmRemove: boolean } | null;

const Row = ({ it }: { it: SheetAction }) => <SheetActionRow attr="participant-action" it={it} />;

/** Everyone in a shared session: the control action one tap away, the rest behind a tap on the row. */
export default function ParticipantsSheet({ localSessionId, onClose }: { localSessionId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const peer = usePeerResolver();
  const mp = useTeamSessionStore((s) => s.connections[localSessionId]);
  const actionsFor = useParticipantActions(localSessionId);
  const [view, setView] = useState<View>(null);
  if (!mp) return null;

  const runAndClose = (a: ParticipantAction) => () => {
    a.run();
    onClose();
  };
  const selected = view && mp.participants.find((p) => p.user_id === view.userId);
  if (view && !selected) setView(null);

  if (view && selected) {
    const { title: name, subtitle: handle } = participantHeader(peer(selected.user_id, { fallbackHandle: selected.handle }));
    const actions = actionsFor(selected);
    const remove = actions.find((a) => a.slug === "remove");
    if (view.confirmRemove && remove) {
      return (
        <BottomSheet title={t("terminal.multiplayerBar.removeFromSession")} onClose={onClose}>
          <div className="px-3 pt-1 pb-2 text-sm text-(--t-text-dim)">
            {t("terminal.multiplayerBar.removeConfirmBody", { name })}
          </div>
          <Row it={{ icon: remove.icon, label: remove.label, slug: "remove-confirm", danger: true, onTap: runAndClose(remove) }} />
          <Row it={{ icon: "lucide:x", label: t("common.action.cancel"), slug: "cancel", onTap: () => setView({ ...view, confirmRemove: false }) }} />
        </BottomSheet>
      );
    }
    return (
      <BottomSheet title={name} onClose={onClose}>
        {handle && <div className="-mt-1 pb-1 text-center text-xs text-(--t-text-dim)">{handle}</div>}
        {actions.map((a) => (
          <Row
            key={a.slug}
            it={{
              icon: a.icon, label: a.label, slug: a.slug, danger: a.danger, disabledReason: a.disabledReason,
              onTap: a.slug === "remove" ? () => setView({ ...view, confirmRemove: true }) : runAndClose(a),
            }}
          />
        ))}
      </BottomSheet>
    );
  }

  return (
    <BottomSheet title={t("terminal.multiplayerBar.people")} onClose={onClose}>
      {mp.participants.map((p) => {
        const who = peer(p.user_id, { fallbackHandle: p.handle });
        const holds = p.user_id === mp.controlHolder;
        const quick = actionsFor(p).find(isControlAction);
        return (
          <div key={p.user_id} data-participant-row={p.user_id} className="flex items-center gap-3 pr-3">
            <button
              className="flex-1 min-w-0 flex items-center gap-3 pl-3 py-2.5 text-left rounded-xl active:bg-(--t-bg-card)"
              aria-haspopup="menu"
              onClick={() => setView({ userId: p.user_id, confirmRemove: false })}
            >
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
            </button>
            {quick && (
              <button
                data-participant-quick={quick.slug}
                className="shrink-0 h-9 px-3 rounded-lg flex items-center gap-1.5 text-[13px] border border-(--t-border) bg-(--t-bg-elevated) text-(--t-text-secondary) aria-disabled:opacity-50"
                {...greyedTapProps(quick.disabledReason, runAndClose(quick))}
              >
                <Icon icon={quick.icon} width={15} />
                {quick.label}
              </button>
            )}
          </div>
        );
      })}
    </BottomSheet>
  );
}
