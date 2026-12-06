import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DbGrant, DbPrincipal, DbPrincipalChange, DbPrincipalId, DbPrivilegeSet } from "@/services/database";
import { membersOf, principalKey, refOf, roleTargets, sameId, type PrincipalRef, type UsersContext } from "@/lib/database/usersModel";
import { FormSelect } from "@/components/shared/FormSelect";
import { CARD_PANE } from "@/components/shared/paneFrame";
import type { ActionChoice } from "../../shared/ExportControls";
import { SMALL_BUTTON, type DataAttributes } from "../shared/ToolFrame";
import { PrincipalGrants } from "./PrincipalGrants";
import { ActionSheet } from "../../mobile/ActionSheet";
import {
  BlockedButton, Chip, KIND_ICON, KindIcon, PrincipalBadges, U, actionClass, blockedText, nameOf, principalSummary,
} from "./usersParts";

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
        <p className="text-xs text-(--t-text-dim)">{principalSummary(t, principal, true)}</p>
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
  grantsError: Error | null;
  grantable: DbPrivilegeSet[];
  ctx: UsersContext;
  mobile: boolean;
  onChange: (change: DbPrincipalChange) => void;
  onGrant: () => void;
  onOpen: (ref: PrincipalRef) => void;
  onRetryGrants: () => void;
}

export function PrincipalSections({
  principal, principals, grants, grantsError, grantable, ctx, mobile, onChange, onGrant, onOpen, onRetryGrants,
}: DetailProps) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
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
        action={mobile || addBlocked ? (
          <BlockedButton
            data-users-add-role=""
            icon="lucide:user-plus"
            iconSize={14}
            label={t(`${U}.memberOf.add`)}
            className={actionClass(mobile)}
            blocked={addBlocked}
            mobile={mobile}
            onRun={() => setPicking(true)}
          />
        ) : (
          <span data-users-add-role="" className="w-44">
            <FormSelect
              compact
              ariaLabel={t(`${U}.memberOf.add`)}
              title={t(`${U}.memberOf.add`)}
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
          {principal.memberOf.map((role) => {
            const row = principals.find((p) => p.kind !== "login" && sameId(p.id, role));
            return (
              <Chip
                key={principalKey(role)}
                data-users-role={principalKey(role)}
                label={principalKey(role)}
                onOpen={row ? () => onOpen(refOf(row)) : undefined}
                removeLabel={t(`${U}.memberOf.remove`, { role: principalKey(role) })}
                removeBlocked={memberBlocked}
                mobile={mobile}
                onRemove={() => membership(role, false)}
              />
            );
          })}
        </ChipRow>
      </DetailSection>
      {(principal.kind === "role" || members.length > 0) && (
        <DetailSection data-users-members="" title={t(`${U}.members.title`)}>
          <ChipRow empty={t(`${U}.members.empty`)}>
            {members.map((m) => <Chip key={principalKey(m.id)} data-users-member={principalKey(m.id)} label={nameOf(m)} mobile={mobile} onOpen={() => onOpen(refOf(m))} />)}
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
            className={actionClass(mobile)}
            blocked={grantBlocked}
            mobile={mobile}
            onRun={onGrant}
          />
        )}
      >
        <PrincipalGrants
          engine={ctx.engine}
          principal={principal}
          grants={grants}
          failed={grantsError}
          revokeBlocked={blockedText(t, "revoke", principal, ctx)}
          mobile={mobile}
          onChange={onChange}
          onRetry={onRetryGrants}
        />
      </DetailSection>
      {picking && (
        <ActionSheet
          title={t(`${U}.memberOf.add`)}
          attr="users-role-target"
          choices={targets.map((r) => ({ key: principalKey(r.id), label: nameOf(r), icon: KIND_ICON[r.kind], run: () => membership(r.id, true) }))}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}
