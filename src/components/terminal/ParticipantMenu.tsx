import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { usePeerResolver } from "@/services/peerName";
import { useTeamSessionStore, type Participant } from "@/stores/teamSessionStore";
import { useControlActions, type ControlAction } from "./participantActions";

const ANCHOR_GAP = 4;

const menuItem = (a: ControlAction): ContextMenuItem => ({
  label: a.label, icon: a.icon, onClick: a.run, disabledReason: a.disabledReason,
});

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

export function ParticipantMenu({ userId, label, ...rest }: ParticipantMenuProps & { userId: string; label: string }) {
  const action = useControlActions(rest.localSessionId)(userId);
  return <MenuTrigger items={action ? [menuItem(action)] : []} label={label} {...rest} />;
}

/** The people an avatar row had no room for, each with their own submenu. */
export function OverflowParticipantMenu({ participants, label, ...rest }: ParticipantMenuProps & {
  participants: Participant[];
  label: string;
}) {
  const { t } = useTranslation();
  const peer = usePeerResolver();
  const controlFor = useControlActions(rest.localSessionId);
  const holder = useTeamSessionStore((s) => s.connections[rest.localSessionId]?.controlHolder);
  const items = participants.map((p): ContextMenuItem => {
    const action = controlFor(p.user_id);
    return {
      label: peer(p.user_id, { fallbackHandle: p.handle }).primary,
      hint: p.user_id === holder ? t("shared.presence.hasControl") : undefined,
      children: action ? [menuItem(action)] : undefined,
    };
  });
  return <MenuTrigger items={items} label={label} {...rest} />;
}
