import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { usePeerResolver } from "@/services/peerName";
import { useTeamSessionStore, type Participant } from "@/stores/teamSessionStore";
import { useParticipantActions, type ParticipantAction } from "./participantActions";

const ANCHOR_GAP = 4;

const menuItems = (actions: ParticipantAction[]): ContextMenuItem[] =>
  actions.map((a) => ({
    label: a.label, icon: a.icon, onClick: a.run, danger: a.danger, divider: a.danger, disabledReason: a.disabledReason,
  }));

/** Opens `items` under or over the trigger on click, at the pointer on right-click. */
function MenuTrigger({ items, direction, label, className = "", children }: {
  items: ContextMenuItem[];
  direction: "up" | "down";
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  if (items.length === 0) return <>{children}</>;
  return (
    <>
      <button
        type="button"
        aria-haspopup="menu"
        aria-label={label}
        data-participant-menu=""
        className={`cursor-pointer focus-visible:outline-1 focus-visible:outline-(--t-accent) ${className}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setPos({ x: r.left, y: direction === "up" ? r.top - ANCHOR_GAP : r.bottom + ANCHOR_GAP });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setPos({ x: e.clientX, y: e.clientY });
        }}
      >
        {children}
      </button>
      {pos && <ContextMenu items={items} pos={pos} onClose={() => setPos(null)} direction={direction} />}
    </>
  );
}

interface ParticipantMenuProps {
  localSessionId: string;
  direction: "up" | "down";
  className?: string;
  children: ReactNode;
}

export function ParticipantMenu({ person, label, ...rest }: ParticipantMenuProps & { person: Participant; label: string }) {
  const actions = useParticipantActions(rest.localSessionId)(person);
  return <MenuTrigger items={menuItems(actions)} label={label} {...rest} />;
}

/** The people an avatar row had no room for, each with their own submenu. */
export function OverflowParticipantMenu({ participants, label, ...rest }: ParticipantMenuProps & {
  participants: Participant[];
  label: string;
}) {
  const { t } = useTranslation();
  const peer = usePeerResolver();
  const actionsFor = useParticipantActions(rest.localSessionId);
  const holder = useTeamSessionStore((s) => s.connections[rest.localSessionId]?.controlHolder);
  const items = participants.map((p): ContextMenuItem => {
    const actions = actionsFor(p);
    return {
      label: peer(p.user_id, { fallbackHandle: p.handle }).primary,
      hint: p.user_id === holder ? t("shared.presence.hasControl") : undefined,
      children: actions.length ? menuItems(actions) : undefined,
    };
  });
  return <MenuTrigger items={items} label={label} {...rest} />;
}
