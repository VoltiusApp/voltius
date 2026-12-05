import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DbGrant, DbPrincipal, DbPrincipalChange, DbPrincipalId, DbPrivilegeSet } from "@/services/database";
import { membersOf, principalKey, roleTargets, type UsersContext } from "@/lib/database/usersModel";
import { FormSelect } from "@/components/shared/FormSelect";
import { CARD_PANE } from "@/components/shared/paneFrame";
import type { ActionChoice } from "../../shared/ExportControls";
import { SMALL_BUTTON, type DataAttributes } from "../shared/ToolFrame";
import { PrincipalGrants } from "./PrincipalGrants";
import { BlockedButton, Chip, KindIcon, PrincipalBadges, U, blockedText, nameOf, principalSummary } from "./usersParts";

function DetailSection({ title, action, children, ...data }: { title: string; action?: ReactNode; children: ReactNode } & DataAttributes) {
  return (
    <section {...data} className="flex flex-col gap-1.5 min-w-0">
      <div className="flex items-center gap-2 min-h-7 px-1">
        <h3 className="flex-1 min-w-0 truncate text-xs font-semibold text-(--t-text-secondary)">{title}</h3>
        {action}
      </div>
      <div className={`min-w-0 ${CARD_PANE}`}>{children}</div>
    </section>
  );
}

const ChipRow = ({ children, empty }: { children: ReactNode[]; empty: string }) => (
  <div className="flex flex-wrap gap-1.5 px-3 py-2.5 min-w-0">
    {children.length ? children : <span className="text-xs text-(--t-text-dim)">{empty}</span>}
  </div>
);

export function DetailHeader({ principal, choices }: { principal: DbPrincipal; choices: ActionChoice[] }) {
  const { t } = useTranslation();
  return (
    <div data-users-detail-header="" className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
      <div className="flex flex-col flex-1 min-w-0">
        <h2 className="flex items-center gap-2 min-w-0 text-base font-semibold text-(--t-text-primary)">
          <KindIcon kind={principal.kind} size={16} />
          <span className="truncate">{nameOf(principal)}</span>
          <PrincipalBadges principal={principal} />
        </h2>
        <p className="text-xs text-(--t-text-dim)">{principalSummary(t, principal)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {choices.map((c) => (
          <BlockedButton
            key={c.key}
            data-users-action={c.key}
            icon={c.icon}
            iconSize={14}
            label={c.label}
            className={`${SMALL_BUTTON} ${c.danger ? "text-(--t-status-error)!" : ""}`}
            blocked={c.disabledReason}
            onRun={c.run}
          />
        ))}
      </div>
    </div>
  );
}

export interface DetailProps {
  principal: DbPrincipal;
  principals: DbPrincipal[];
  grants: DbGrant[] | null;
  grantable: DbPrivilegeSet[];
  ctx: UsersContext;
  mobile: boolean;
  onChange: (change: DbPrincipalChange) => void;
  onGrant: () => void;
  onOpen: (id: DbPrincipalId) => void;
}

/** Memberships, members and grants: the desktop pane and the mobile screen stack the same sections. */
export function PrincipalSections({ principal, principals, grants, grantable, ctx, mobile, onChange, onGrant, onOpen }: DetailProps) {
  const { t } = useTranslation();
  const memberBlocked = blockedText(t, "member", principal, ctx);
  const targets = roleTargets(ctx.engine, principals, principal);
  const members = membersOf(principals, principal.id);
  const grantBlocked = blockedText(t, "grant", principal, ctx) ?? (grantable.some((s) => s.names.length) ? undefined : t(`${U}.grant.nothing`));
  const membership = (role: DbPrincipalId, add: boolean) => onChange({ kind: "membership", id: principal.id, role, add });
  const addBlocked = memberBlocked ?? (targets.length ? undefined : t(`${U}.memberOf.noTargets`));

  return (
    <>
      <DetailSection
        data-users-member-of=""
        title={t(`${U}.memberOf.title`)}
        action={(
          <span data-users-add-role="" title={addBlocked} className="w-44">
            <FormSelect
              compact
              ariaLabel={t(`${U}.memberOf.add`)}
              title={t(`${U}.memberOf.add`)}
              disabled={!!addBlocked}
              value=""
              options={[
                { value: "", label: t(`${U}.memberOf.add`), disabled: true },
                ...targets.map((r) => ({ value: principalKey(r.id), label: nameOf(r) })),
              ]}
              onChange={(key) => {
                const role = targets.find((r) => principalKey(r.id) === key);
                if (role) membership(role.id, true);
              }}
            />
          </span>
        )}
      >
        <ChipRow empty={t(`${U}.memberOf.empty`)}>
          {principal.memberOf.map((role) => (
            <Chip
              key={principalKey(role)}
              data-users-role={principalKey(role)}
              label={principalKey(role)}
              onOpen={principals.some((p) => principalKey(p.id) === principalKey(role)) ? () => onOpen(role) : undefined}
              removeLabel={t(`${U}.memberOf.remove`, { role: principalKey(role) })}
              removeBlocked={memberBlocked}
              onRemove={() => membership(role, false)}
            />
          ))}
        </ChipRow>
      </DetailSection>
      {(principal.kind === "role" || members.length > 0) && (
        <DetailSection data-users-members="" title={t(`${U}.members.title`)}>
          <ChipRow empty={t(`${U}.members.empty`)}>
            {members.map((m) => <Chip key={principalKey(m.id)} data-users-member={principalKey(m.id)} label={nameOf(m)} onOpen={() => onOpen(m.id)} />)}
          </ChipRow>
        </DetailSection>
      )}
      <DetailSection
        data-users-grants-section=""
        title={t(`${U}.grants.title`)}
        action={(
          <BlockedButton
            data-users-grant-open=""
            icon="lucide:shield-plus"
            iconSize={14}
            label={t(`${U}.action.grant`)}
            className={SMALL_BUTTON}
            blocked={grantBlocked}
            onRun={onGrant}
          />
        )}
      >
        <PrincipalGrants
          engine={ctx.engine}
          principal={principal}
          grants={grants}
          revokeBlocked={blockedText(t, "revoke", principal, ctx)}
          mobile={mobile}
          onChange={onChange}
        />
      </DetailSection>
    </>
  );
}
