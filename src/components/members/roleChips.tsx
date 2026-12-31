import type { CSSProperties } from "react";
import { Icon } from "@iconify/react";
import { choiceHover, tint } from "@/components/shared/selectableChip";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { TeamMember, TeamRole } from "@/services/teamService";
// Both from the service, not the hook: @/hooks/usePermission pulls teamService
// and i18n in at runtime, which every consumer of this leaf module would then
// have to mock.
import { PERM_BITS, PERM_META, type MemberReadOnlyReason, type Permission, type RuleSubject } from "@/services/permissions";
import { memberLabel } from "@/services/memberLabel";
import { reasonTitle } from "@/components/shared/greyed";

export const ROLE_META: Record<string, { color: string }> = {
  owner:          { color: "#a78bfa" },
  manager:        { color: "#60a5fa" },
  editor:         { color: "#34d399" },
  member:         { color: "var(--t-text-secondary)" },
  "connect-only": { color: "#f59e0b" },
};

export const READONLY_REASON_KEYS: Record<MemberReadOnlyReason, string> = {
  noManage: "members.permissions.readOnlyNoManage",
  owner: "members.permissions.readOnlyOwner",
  self: "members.permissions.readOnlySelf",
  higherRole: "members.permissions.readOnlyHigherRole",
  notHeld: "members.permissions.readOnlyNotHeld",
};

export const readOnlyReasonText = (t: TFunction, kind: MemberReadOnlyReason | null): string | null =>
  kind ? t(READONLY_REASON_KEYS[kind]) : null;

/**
 * A role's display name. The built-in roles arrive from the server as fixed
 * English ids ("owner", "connect-only") and are translated; a custom role's
 * name is the team's own words and is shown as written.
 */
export function roleLabel(t: TFunction, name: string): string {
  return Object.prototype.hasOwnProperty.call(ROLE_META, name) ? t(`members.roleName.${name}`) : name;
}

export function roleChangeCopy(t: TFunction, role: TeamRole, member: TeamMember, assigning: boolean) {
  const vars = { role: roleLabel(t, role.name), name: memberLabel(member) };
  return assigning
    ? { pending: t("members.toast.assigningRoleTo", vars), success: t("members.toast.roleAssignedTo", vars), label: t("members.history.assignRole", vars) }
    : { pending: t("members.toast.removingRoleFrom", vars), success: t("members.toast.roleRemovedFrom", vars), label: t("members.history.removeRole", vars) };
}

export function rolesGranting(t: TFunction, roles: TeamRole[], roleIds: string[], locked: boolean, permission: Permission): string[] {
  return roles
    .filter((r) => (!locked || r.is_builtin) && roleIds.includes(r.id) && (r.permissions & PERM_BITS[permission]) !== 0)
    .map((r) => roleLabel(t, r.name));
}

export function ruleSubjectLabel(t: TFunction, s: RuleSubject, roles: TeamRole[], members: TeamMember[]): string {
  if (s.type === "everyone") return t("shared.permissions.everyone");
  if (s.type === "role") return roleLabel(t, roles.find((r) => r.id === s.id)?.name ?? "?");
  return memberLabel(members.find((m) => m.user_id === s.id));
}

/**
 * Chip colours for a role: its own colour wins, then the built-in palette,
 * then the caller's fallback.
 */
export function roleChipColors(name: string, override?: string | null, fallback = "var(--t-accent)") {
  const color = override ?? ROLE_META[name]?.color ?? fallback;
  return { color, bg: tint(color, 14), border: tint(color, 60) };
}

export function roleToggleStyle(name: string, active: boolean, override?: string | null, fallback?: string): CSSProperties {
  if (!active) return { background: "transparent", color: "var(--t-text-dim)", border: `1px solid ${tint("var(--t-text-dim)", 30)}` };
  const { color, bg, border } = roleChipColors(name, override, fallback);
  return { background: bg, color, border: `1px solid ${border}` };
}

export function RoleNamePill({ name }: { name: string }) {
  const { t } = useTranslation();
  const { color, bg } = roleChipColors(name);
  return (
    <span className="shrink-0 text-3xs px-2 py-0.5 rounded-full" style={{ color, background: bg }}>
      {roleLabel(t, name)}
    </span>
  );
}

export function permissionLabel(t: TFunction, permission: Permission): string {
  return t(`members.permission.${permission}`, { defaultValue: PERM_META[permission]?.label ?? permission });
}

/** Why a control that depends on `permission` is greyed out. */
export const needsPermission = (t: TFunction, permission: Permission, label = permissionLabel(t, permission)): string =>
  t("shared.permissions.section.requiresConnect", { connect: label });

export const requirementNote = (t: TFunction, unmet: Permission | null, label?: string) =>
  ({ note: unmet ? needsPermission(t, unmet, label) : undefined, allowBlocked: unmet !== null });

/**
 * The precise half of the role explanation: exactly which permissions a role
 * grants, derived from its bits. The plain-language counterpart is
 * `members.roleBlurb.*`, which only the built-in roles have.
 */
export function RolePermissionTooltip({ role, color }: { role: TeamRole; color: string }) {
  const { t } = useTranslation();
  const permLabels = Object.entries(PERM_BITS)
    .filter(([, bit]) => (role.permissions & bit) !== 0)
    .map(([p]) => permissionLabel(t, p as Permission));

  if (permLabels.length === 0) return null;

  return (
    <div
      className="absolute bottom-full left-0 mb-1.5 z-50 rounded-lg p-2 text-3xs min-w-[140px] max-w-[200px] pointer-events-none"
      style={{
        background: "var(--t-bg-card)",
        boxShadow: "var(--t-ring), var(--t-elev-2)",
        color: "var(--t-text-primary)",
      }}
    >
      <p className="font-semibold mb-1">{roleLabel(t, role.name)}</p>
      <ul className="space-y-0.5">
        {permLabels.slice(0, 8).map((l) => (
          <li key={l} className="flex items-center gap-1" style={{ color: "var(--t-text-dim)" }}>
            <Icon icon="lucide:check" width={8} style={{ color }} />
            {l}
          </li>
        ))}
        {permLabels.length > 8 && (
          <li style={{ color: "var(--t-text-dim)" }}>{t("members.morePermissions", { count: permLabels.length - 8 })}</li>
        )}
      </ul>
    </div>
  );
}

/**
 * The plain-language half: one line saying what a role is for, shown where a
 * role is being *granted* rather than merely displayed. Only the built-in roles
 * have one, so a custom role renders nothing.
 */
export function RoleBlurb({ name }: { name: string }) {
  const { t } = useTranslation();
  const text = t(`members.roleBlurb.${name}`, { defaultValue: "" });
  if (!text) return null;
  return <p className="text-2xs" style={{ color: "var(--t-text-secondary)" }}>{text}</p>;
}

const VARIANT_CLASS = {
  pill: "text-3xs px-2 py-0.5 rounded-full font-medium transition-all",
  chip: "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all",
  "chip-sm": "flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all",
} as const;

interface RoleToggleChipProps {
  name: string;
  active: boolean;
  onClick: () => void;
  /** "pill" is the bare filter/row chip; the "chip" variants carry a tick. */
  variant?: keyof typeof VARIANT_CLASS;
  color?: string | null;
  fallbackColor?: string;
  disabled?: boolean;
  disabledReason?: string;
  /**
   * Show the plain-language `members.roleBlurb.*` line under an active chip —
   * for the surfaces where a role is being *granted*, not merely displayed.
   * Only the built-in roles have one, so a custom role shows nothing.
   */
  blurb?: boolean;
}

export function RoleToggleChip({
  name, active, onClick, variant = "chip", color: override, fallbackColor, disabled, disabledReason, blurb,
}: RoleToggleChipProps) {
  const { t } = useTranslation();
  const button = (
    <button
      onClick={onClick}
      disabled={disabled || !!disabledReason}
      {...reasonTitle(disabledReason)}
      className={`${VARIANT_CLASS[variant]} disabled:opacity-50 disabled:cursor-not-allowed${choiceHover(active)}`}
      aria-pressed={active}
      style={roleToggleStyle(name, active, override, fallbackColor)}
    >
      {variant !== "pill" && active && <Icon icon="lucide:check" width={9} />}
      {roleLabel(t, name)}
    </button>
  );

  if (!blurb || !active) return button;
  return (
    <div className="flex flex-col gap-1">
      {button}
      <RoleBlurb name={name} />
    </div>
  );
}
