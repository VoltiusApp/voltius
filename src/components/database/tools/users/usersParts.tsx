import type { ComponentProps } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbPrincipal, DbPrincipalChange, DbPrincipalFlag, DbPrincipalKind } from "@/services/database";
import {
  actionBlocked, changeBlocked, changedPick, loginEnabled, loginOff, principalKey, type UsersAction, type UsersContext,
} from "@/lib/database/usersModel";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import type { ActionChoice } from "../../shared/ExportControls";
import { SMALL_BUTTON, type DataAttributes } from "../shared/ToolFrame";

export const U = "database.tools.users";

export const KIND_ICON: Record<DbPrincipalKind, string> = { user: "lucide:user", role: "lucide:users", login: "lucide:key-round" };

export const blockedText = (t: TFunction, action: UsersAction, p: DbPrincipal, ctx: UsersContext) => {
  const key = actionBlocked(action, p, ctx);
  return key ? t(key) : undefined;
};

type BadgeKey = "you" | "superuser" | "disabled" | "noLogin";

export function badgeKeys(p: DbPrincipal): BadgeKey[] {
  const off = loginOff(p);
  return [
    p.current && "you",
    p.flags.includes("superuser") && "superuser",
    off && "disabled",
    !off && !p.canLogin && p.kind !== "role" && "noLogin",
  ].filter((k): k is BadgeKey => !!k);
}

export function PrincipalBadges({ principal }: { principal: DbPrincipal }) {
  const { t } = useTranslation();
  return (
    <>
      {badgeKeys(principal).map((key) => (
        <span
          key={key}
          data-users-badge={key}
          className={`shrink-0 px-1 rounded text-[0.6875rem] font-semibold whitespace-nowrap ${key === "you" || key === "superuser"
            ? "text-(--t-accent) bg-[color-mix(in_srgb,var(--t-accent)_14%,transparent)]"
            : "text-(--t-text-secondary) bg-(--t-bg-input)"}`}
        >
          {t(`${U}.badge.${key}`)}
        </span>
      ))}
    </>
  );
}

export const KindIcon = ({ kind, size = 14, className = "" }: { kind: DbPrincipalKind; size?: number; className?: string }) => (
  <Icon icon={KIND_ICON[kind]} width={size} className={`shrink-0 text-(--t-text-dim) ${className}`} />
);

const BADGED: readonly DbPrincipalFlag[] = ["superuser", "disabled"];

/** `besideBadges`: leaves out the flags a badge already names. */
export const principalSummary = (t: TFunction, p: DbPrincipal, besideBadges = false) =>
  [t(`${U}.kind.${p.kind}`), ...p.flags.filter((f) => !besideBadges || !BADGED.includes(f)).map((f) => t(`${U}.flag.${f}`))].join(" · ");

export const nameOf = (p: DbPrincipal) => principalKey(p.id);

export const detailSubtitle = (t: TFunction, p: DbPrincipal) =>
  [principalSummary(t, p), ...badgeKeys(p).filter((k) => k === "you" || k === "noLogin").map((k) => t(`${U}.badge.${k}`))].join(" · ");

export interface PrincipalHandlers {
  change: (change: DbPrincipalChange) => void;
  password: () => void;
  addToDatabase: () => void;
}

export function principalChoices(t: TFunction, p: DbPrincipal, ctx: UsersContext, on: PrincipalHandlers): ActionChoice[] {
  const enabled = loginEnabled(ctx.engine, p);
  const choices: ActionChoice[] = [
    { key: "password", label: t(`${U}.action.password`), icon: "lucide:key-round", disabledReason: blockedText(t, "password", p, ctx), run: on.password },
    {
      key: "login",
      label: t(`${U}.action.${enabled ? "disableLogin" : "enableLogin"}`),
      icon: enabled ? "lucide:lock" : "lucide:lock-open",
      disabledReason: blockedText(t, "login", p, ctx),
      danger: enabled,
      run: () => on.change({ kind: "setLogin", id: p.id, principal: p.kind, enabled: !enabled }),
    },
    { key: "drop", label: t(`${U}.action.drop`), icon: "lucide:trash-2", danger: true, disabledReason: blockedText(t, "drop", p, ctx), run: () => on.change({ kind: "drop", id: p.id, principal: p.kind }) },
  ];
  if (p.kind !== "login") return choices;
  const blocked = changeBlocked(ctx);
  return [
    { key: "addToDatabase", label: t(`${U}.action.addToDatabase`), icon: "lucide:user-plus", disabledReason: blocked ? t(blocked) : undefined, run: on.addToDatabase },
    ...choices,
  ];
}

export const destructive = (change: DbPrincipalChange) => change.kind === "drop" || (change.kind === "setLogin" && !change.enabled);

export function changeKey(change: DbPrincipalChange): string {
  switch (change.kind) {
    case "setLogin": return change.enabled ? "enableLogin" : "disableLogin";
    case "membership": return change.add ? "addMember" : "removeMember";
    case "create": return change.role ? "createRole" : "createUser";
    default: return change.kind;
  }
}

export const changeName = (change: DbPrincipalChange) => principalKey(changedPick(change));

/** Touch shows no tooltip, so on mobile a greyed control says its reason when tapped. */
export const greyed = (mobile: boolean, blocked: string | null | undefined, run: () => void) =>
  (mobile ? greyedTapProps(blocked, run) : {
    "aria-disabled": !!blocked || undefined,
    title: blocked ?? undefined,
    onClick: () => { if (!blocked) run(); },
  });

export const actionClass = (mobile: boolean) => (mobile ? "h-10! px-3! text-sm!" : SMALL_BUTTON);

export const iconActionClass = (mobile: boolean) => `shrink-0 px-0! justify-center ${mobile ? "h-10! w-10!" : "h-7! w-7!"}`;

export function Chip({ label, title, warn = false, onRemove, removeLabel, removeBlocked, onOpen, mobile = false, ...data }: {
  label: string;
  title?: string;
  warn?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
  removeBlocked?: string;
  onOpen?: () => void;
  mobile?: boolean;
} & DataAttributes) {
  return (
    <span
      {...data}
      title={title}
      className={`inline-flex items-center gap-1 max-w-full min-w-0 rounded ${warn
        ? "bg-[color-mix(in_srgb,var(--t-status-warning)_14%,transparent)] text-(--t-status-warning)"
        : "bg-(--t-bg-input) text-(--t-text-primary)"} ${mobile ? "h-8 pl-3 text-sm" : "h-6 px-2 text-xs"} ${mobile && !onRemove ? "pr-3" : ""}`}
    >
      {onOpen
        ? <button type="button" className="min-w-0 truncate text-left underline-offset-2 hover:underline" onClick={onOpen}>{label}</button>
        : <span className="truncate">{label}</span>}
      {onRemove && (
        <button
          type="button"
          data-users-chip-remove=""
          aria-label={removeLabel}
          {...greyed(mobile, removeBlocked, onRemove)}
          title={removeBlocked ?? removeLabel}
          className={`shrink-0 flex items-center justify-center rounded text-(--t-text-dim) hover:text-(--t-text-primary) aria-disabled:opacity-50 ${mobile ? "w-10 h-10 -my-1" : "-mr-1 p-0.5"}`}
        >
          <Icon icon="lucide:x" width={mobile ? 16 : 12} />
        </button>
      )}
    </span>
  );
}

export function BlockedButton({ blocked, onRun, mobile = false, ...rest }: Omit<ComponentProps<typeof ToolbarButton>, "onClick" | "title"> & {
  blocked: string | null | undefined; onRun: () => void; mobile?: boolean;
}) {
  return <ToolbarButton {...rest} {...greyed(mobile, blocked, onRun)} title={blocked ?? rest.label} />;
}
