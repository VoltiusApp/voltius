import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { FormSection } from "@/components/shared/Panel";
import { MemberPermissionsLock } from "@/components/shared/BusinessLockBanner";
import { MemberRoleChips } from "@/components/members/panels/MemberRoleChips";
import { PermissionOverrideRow, overrideStateOf, applyOverrideState, type OverrideState } from "@/components/members/panels/PermissionOverrideRow";
import { permissionLabel, readOnlyReasonText, requirementNote, roleLabel, rolesGranting } from "@/components/members/roleChips";
import { useSubjectLabel } from "@/components/preview/PreviewScope";
import { AccessHeading } from "@/components/preview/AccessHeading";
import { useBusinessLock } from "@/hooks/useBusinessLock";
import { useMyUserId } from "@/hooks/useMyUserId";
import { heldBits, useOwnPermissions } from "@/hooks/usePermission";
import type { MemberDraft } from "@/services/permissionPreview";
import {
  PERM_BITS, PERMISSION_GROUPS, effectivePermissions, hasBuiltinRole, overrideRowLocked,
  memberReadOnly, isEditablePermission, resolveObjectPermissions, unmetRequirement, type Permission,
} from "@/services/permissions";
import { useTeamStore } from "@/stores/teamStore";
import { touchSize } from "@/components/mobile/touch";
import { DisclosureToggle } from "@/components/shared/DisclosureToggle";
import type { TeamRole } from "@/stores/teamStore";
import { saveNeedsConfirm, usePreviewStore } from "@/stores/previewStore";
import { unsavedChangeCount, type SaveFailure } from "@/services/viewAsSave";
import { shownPreview, subjectRecord } from "@/services/previewSnapshot";

const NO_ROLES: TeamRole[] = [];

const changedFrom = <T,>(saved: T, shown: T): boolean => saved !== shown;

const draftNote = (t: TFunction, from: OverrideState, to: OverrideState): string | undefined =>
  changedFrom(from, to)
    ? t("members.viewAs.draftChange", { from: t(`members.permissions.state.${from}`), to: t(`members.permissions.state.${to}`) })
    : undefined;

function SaveFailures({ failures, roles }: { failures: SaveFailure[]; roles: TeamRole[] }) {
  const { t } = useTranslation();
  if (failures.length === 0) return null;
  return (
    <ul className="space-y-1 px-1 text-2xs" style={{ color: "var(--t-status-error)" }}>
      {failures.map((f) => {
        const role = roles.find((r) => r.id === f.roleId);
        const step = t(`members.viewAs.step.${f.step}`, { role: role ? roleLabel(t, role.name) : f.roleId });
        return <li key={`${f.step}:${f.roleId ?? ""}`}>{step}: {f.message}</li>;
      })}
    </ul>
  );
}

export function MemberAccessPanel() {
  const { t } = useTranslation();
  const session = usePreviewStore((s) => s.session);
  const result = usePreviewStore((s) => s.result);
  const draft = usePreviewStore((s) => s.draft);
  const failures = usePreviewStore((s) => s.saveFailures);
  const name = useSubjectLabel();
  const teamId = session?.teamId ?? "";
  const members = useTeamStore((s) => s.membersByTeam[teamId]);
  const roles = useTeamStore((s) => s.rolesByTeam[teamId]) ?? NO_ROLES;
  const record = useTeamStore((s) => subjectRecord(s, session));
  const member = record && "user_id" in record ? record : undefined;
  const myUserId = useMyUserId();
  const can = useOwnPermissions();
  const { locked } = useBusinessLock(teamId);
  const [showAll, setShowAll] = useState(false);
  if (!session || !member || !result) return null;

  const allow = member.permission_allow ?? 0;
  const deny = member.permission_deny ?? 0;
  const shown: MemberDraft = draft && "role_ids" in draft ? draft : { role_ids: member.role_ids, allow, deny };
  const update = (next: MemberDraft) => usePreviewStore.getState().setDraft(unsavedChangeCount(next, member) === 0 ? null : next);

  const { kind: readOnlyKind, roleBlock, offendingBits, lockedEmpty } = memberReadOnly({
    member,
    viewerRoleIds: members?.find((m) => m.user_id === myUserId)?.role_ids ?? null,
    viewerBits: heldBits(can, session.vaultId),
    canManageMembers: can("MANAGE_MEMBERS", session.vaultId),
    isTargetOwner: hasBuiltinRole(member, "owner", roles),
    isMe: member.user_id === myUserId,
    teamRoles: roles,
    locked,
  });
  const readOnlyReason = readOnlyReasonText(t, readOnlyKind);
  const roleReadOnlyReason = readOnlyReasonText(t, roleBlock);

  const currentBits = result.current.team_bits;
  const shownBits = shownPreview(result).team_bits;
  const shownMember = { ...member, role_ids: shown.role_ids, permission_allow: shown.allow, permission_deny: shown.deny };
  const memberEffective = effectivePermissions(shownMember, roles, locked);
  const shownMask = resolveObjectPermissions(shownMember, roles, null, locked);
  const needs = (p: Permission) => requirementNote(t, unmetRequirement(p, shownMask));
  const grantingRoles = (permission: Permission) => rolesGranting(t, roles, shown.role_ids, locked, permission);

  const groups = PERMISSION_GROUPS.map((g) => ({ key: g.key, permissions: g.permissions.filter((p) => (PERM_BITS[p] & (currentBits | shownBits)) !== 0) }))
    .filter((g) => g.permissions.length > 0);

  const rows = PERMISSION_GROUPS.flatMap((g) => g.permissions).filter((p) => isEditablePermission(p, allow | deny | shown.allow | shown.deny));
  const overrideRows = (showAll ? rows : rows.filter((p) => overrideStateOf(p, allow, deny) !== "inherit" || overrideStateOf(p, shown.allow, shown.deny) !== "inherit"));

  const loseKey = saveNeedsConfirm(result) === "memberKeyLoss";

  return (
    <div data-testid="member-access-panel" className="p-4 space-y-3">
      <AccessHeading title={t("members.viewAs.access.title", { name })} />

      <FormSection label={t("members.viewAs.access.can", { name })}>
        {groups.map((g) => (
          <div key={g.key}>
            <p className="text-3xs font-bold uppercase section-label tracking-widest text-(--t-text-dim) opacity-70 mb-0.5">
              {t(`members.permissions.group.${g.key}`)}
            </p>
            {g.permissions.map((p) => {
              const has = (shownBits & PERM_BITS[p]) !== 0;
              return (
                <p key={p} className="flex items-center gap-1.5 py-0.5 text-xs" style={{ color: has ? "var(--t-text-primary)" : "var(--t-text-dim)" }}>
                  <Icon icon={has ? "lucide:check" : "lucide:x"} width={11} />
                  {permissionLabel(t, p)}
                  {changedFrom((currentBits & PERM_BITS[p]) !== 0, has) && (
                    <span className="text-3xs text-(--t-accent)">{t("members.viewAs.draftTag")}</span>
                  )}
                </p>
              );
            })}
          </div>
        ))}
        {loseKey && <p className="text-2xs" style={{ color: "var(--t-status-error)" }}>{t("members.viewAs.keyLoss", { name })}</p>}
      </FormSection>

      <FormSection label={t("members.roles")}>
        <MemberRoleChips
          teamId={teamId}
          roles={roles}
          roleIds={shown.role_ids}
          readOnlyReason={roleReadOnlyReason}
          showOwner
          size={touchSize()}
          ownerReason={t("members.viewAs.ownerElsewhere")}
          onToggle={(role) => update({ ...shown, role_ids: shown.role_ids.includes(role.id) ? shown.role_ids.filter((id) => id !== role.id) : [...shown.role_ids, role.id] })}
        />
      </FormSection>

      <FormSection label={t("members.permissions.title")}>
        <MemberPermissionsLock teamId={teamId} name={name} hasOverrides={(allow | deny) !== 0} />
        {!lockedEmpty && (
          <>
          {readOnlyReason && <p className="text-3xs text-(--t-text-dim)">{readOnlyReason}</p>}
          {overrideRows.map((p) => (
            <PermissionOverrideRow
              key={p}
              permission={p}
              toggleSize={touchSize()}
              state={overrideStateOf(p, shown.allow, shown.deny)}
              inheritedFrom={grantingRoles(p)}
              granted={(memberEffective & PERM_BITS[p]) !== 0}
              disabled={locked || overrideRowLocked(readOnlyKind, p, offendingBits)}
              allowBlocked={needs(p).allowBlocked}
              note={draftNote(t, overrideStateOf(p, allow, deny), overrideStateOf(p, shown.allow, shown.deny)) ?? needs(p).note}
              onChange={(next) => update({ ...shown, ...applyOverrideState(p, shown.allow, shown.deny, next) })}
            />
          ))}
          <DisclosureToggle look="compact" open={showAll} onToggle={() => setShowAll((v) => !v)} label={t("members.viewAs.access.allPermissions")} />
          </>
        )}
      </FormSection>

      <SaveFailures failures={failures} roles={roles} />
    </div>
  );
}
