import type { ComponentProps } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbPrincipal, DbPrincipalChange, DbPrincipalKind } from "@/services/database";
import { actionBlocked, changeBlocked, loginEnabled, principalKey, type UsersAction, type UsersContext } from "@/lib/database/usersModel";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import type { ActionChoice } from "../../shared/ExportControls";
import type { DataAttributes } from "../shared/ToolFrame";

export const U = "database.tools.users";

export const KIND_ICON: Record<DbPrincipalKind, string> = { user: "lucide:user", role: "lucide:users", login: "lucide:key-round" };

export const blockedText = (t: TFunction, action: UsersAction, p: DbPrincipal, ctx: UsersContext) => {
  const key = actionBlocked(action, p, ctx);
  return key ? t(key) : undefined;
};

type BadgeKey = "you" | "superuser" | "disabled" | "noLogin";

function badgeKeys(p: DbPrincipal): BadgeKey[] {
  const off = p.flags.includes("disabled") || p.flags.includes("locked");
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

/** "Role · Superuser · Create databases": the kind, then every flag. */
export const principalSummary = (t: TFunction, p: DbPrincipal) =>
  [t(`${U}.kind.${p.kind}`), ...p.flags.map((f) => t(`${U}.flag.${f}`))].join(" · ");

export const nameOf = (p: DbPrincipal) => principalKey(p.id);

export interface PrincipalHandlers {
  change: (change: DbPrincipalChange) => void;
  password: () => void;
  addToDatabase: () => void;
}

/** The principal's own actions, greyed with their reason; desktop buttons and the mobile sheet both list these. */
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
      run: () => on.change({ kind: "setLogin", id: p.id, enabled: !enabled }),
    },
    { key: "drop", label: t(`${U}.action.drop`), icon: "lucide:trash-2", danger: true, disabledReason: blockedText(t, "drop", p, ctx), run: () => on.change({ kind: "drop", id: p.id }) },
  ];
  if (p.kind !== "login") return choices;
  const blocked = changeBlocked(ctx);
  return [
    { key: "addToDatabase", label: t(`${U}.action.addToDatabase`), icon: "lucide:user-plus", disabledReason: blocked ? t(blocked) : undefined, run: on.addToDatabase },
    ...choices,
  ];
}

/** Destructive changes confirm in the danger style. */
export const destructive = (change: DbPrincipalChange) => change.kind === "drop" || (change.kind === "setLogin" && !change.enabled);

export function changeKey(change: DbPrincipalChange): string {
  switch (change.kind) {
    case "setLogin": return change.enabled ? "enableLogin" : "disableLogin";
    case "membership": return change.add ? "addMember" : "removeMember";
    case "create": return change.role ? "createRole" : "createUser";
    default: return change.kind;
  }
}

export const changeName = (change: DbPrincipalChange) =>
  (change.kind === "create" ? principalKey({ name: change.name, host: change.host }) : principalKey(change.id));

export function Chip({ label, title, onRemove, removeLabel, removeBlocked, onOpen, ...data }: {
  label: string;
  title?: string;
  onRemove?: () => void;
  removeLabel?: string;
  removeBlocked?: string;
  onOpen?: () => void;
} & DataAttributes) {
  const text = <span className="truncate">{label}</span>;
  return (
    <span {...data} title={title} className="inline-flex items-center gap-1 max-w-full min-w-0 h-6 px-2 rounded bg-(--t-bg-input) text-xs text-(--t-text-primary)">
      {onOpen ? <button type="button" className="min-w-0 truncate text-left underline-offset-2 hover:underline" onClick={onOpen}>{label}</button> : text}
      {onRemove && (
        <button
          type="button"
          data-users-chip-remove=""
          aria-label={removeLabel}
          title={removeBlocked ?? removeLabel}
          aria-disabled={!!removeBlocked || undefined}
          className="shrink-0 -mr-1 p-0.5 rounded text-(--t-text-dim) hover:text-(--t-text-primary) aria-disabled:opacity-50"
          onClick={() => { if (!removeBlocked) onRemove(); }}
        >
          <Icon icon="lucide:x" width={12} />
        </button>
      )}
    </span>
  );
}

/** A toolbar button greyed with its reason as the tooltip; a click then does nothing. */
export function BlockedButton({ blocked, onRun, ...rest }: Omit<ComponentProps<typeof ToolbarButton>, "onClick" | "title"> & {
  blocked: string | null | undefined; onRun: () => void;
}) {
  return (
    <ToolbarButton
      {...rest}
      title={blocked ?? rest.label}
      aria-disabled={!!blocked || undefined}
      onClick={() => { if (!blocked) onRun(); }}
    />
  );
}

export const ICON_BUTTON = "shrink-0 h-7! w-7! px-0! justify-center";
