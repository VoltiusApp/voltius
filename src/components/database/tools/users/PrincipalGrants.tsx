import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/types";
import type { DbGrant, DbPrincipal, DbPrincipalChange } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { groupGrants, objectKey, objectLabel, type GrantGroup } from "@/lib/database/usersModel";
import { EmptyNote } from "../../shared/ResultStates";
import { MonitorTable, RowCard, type MonitorColumn } from "../monitor/monitorParts";
import { BlockedButton, Chip, U, actionClass, iconActionClass } from "./usersParts";

const groupKey = (g: GrantGroup) => objectKey(g.object);

const Note = ({ text }: { text: string }) => <div className="py-6"><EmptyNote>{text}</EmptyNote></div>;

function GrantChip({ grant, revokeBlocked, mobile, onRevoke }: { grant: DbGrant; revokeBlocked?: string; mobile: boolean; onRevoke: () => void }) {
  const { t } = useTranslation();
  const state = grant.state === "granted" ? "" : ` · ${t(`${U}.grantState.${grant.state}`)}`;
  return (
    <Chip
      data-users-grant={grant.privilege}
      data-users-grant-state={grant.state}
      label={`${grant.privilege}${state}`}
      warn={grant.state === "denied"}
      title={grant.state === "granted" ? undefined : t(`${U}.grantStateTip.${grant.state}`)}
      removeLabel={t(`${U}.action.revokeOne`, { privilege: grant.privilege })}
      removeBlocked={revokeBlocked}
      mobile={mobile}
      onRemove={onRevoke}
    />
  );
}

export function PrincipalGrants({ engine, principal, grants, failed, revokeBlocked, mobile, onChange, onRetry }: {
  engine: DatabaseEngine;
  principal: DbPrincipal;
  grants: DbGrant[] | null;
  failed: Error | null;
  revokeBlocked?: string;
  mobile: boolean;
  onChange: (change: DbPrincipalChange) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (!grants && failed) {
    return (
      <div data-users-grants-failed="" className="flex flex-wrap items-center gap-3 px-3 py-3">
        <p role="alert" className="flex-1 min-w-0 text-xs wrap-break-word text-(--t-status-error)">
          {t(`${U}.grants.failed`, { error: describeError(failed, t) })}
        </p>
        <BlockedButton
          data-users-grants-retry=""
          icon="lucide:rotate-ccw"
          iconSize={14}
          label={t("database.tools.tryAgain")}
          className={actionClass(mobile)}
          blocked={null}
          onRun={onRetry}
        />
      </div>
    );
  }
  if (!grants) return <Note text={t(`${U}.grants.loading`)} />;
  const groups = groupGrants(grants);
  const label = (g: GrantGroup) => objectLabel(engine, g.object, t(`${U}.object.server`));
  const revoke = (g: GrantGroup, privileges: string[]) => onChange({ kind: "revoke", id: principal.id, principal: principal.kind, object: g.object, privileges });
  const object = (g: GrantGroup) => (
    <span className="flex flex-col min-w-0">
      <span className="truncate font-mono text-xs text-(--t-text-primary)" title={label(g)}>{label(g)}</span>
      <span className="text-xs text-(--t-text-dim)">{t(`${U}.objectKind.${g.object.kind}`)}</span>
    </span>
  );
  const chips = (g: GrantGroup) => (
    <span className="flex flex-wrap gap-1 min-w-0">
      {g.grants.map((grant) => (
        <GrantChip key={`${grant.privilege}:${grant.state}`} grant={grant} revokeBlocked={revokeBlocked} mobile={mobile} onRevoke={() => revoke(g, [grant.privilege])} />
      ))}
    </span>
  );
  const revokeAll = (g: GrantGroup) => (
    <BlockedButton
      data-users-revoke-object=""
      compact
      icon="lucide:shield-minus"
      iconSize={14}
      label={t(`${U}.action.revokeAll`)}
      aria-label={t(`${U}.action.revokeAll`)}
      className={iconActionClass(mobile)}
      blocked={revokeBlocked}
      mobile={mobile}
      onRun={() => revoke(g, g.grants.map((x) => x.privilege))}
    />
  );

  if (!groups.length) return <Note text={t(`${U}.grants.empty`)} />;
  if (mobile) {
    return (
      <RowCard
        className=""
        rows={groups}
        rowKey={groupKey}
        render={(g) => (
          <div data-users-grant-object={label(g)} className="flex items-start gap-2 px-4 py-3">
            <div className="flex flex-col flex-1 gap-2 min-w-0">{object(g)}{chips(g)}</div>
            {revokeAll(g)}
          </div>
        )}
      />
    );
  }
  const columns: MonitorColumn<GrantGroup>[] = [
    { key: "object", label: t(`${U}.grants.object`), width: "w-56", cell: object },
    { key: "privileges", label: t(`${U}.grants.privileges`), wrap: true, cell: chips },
    { key: "actions", label: t(`${U}.grants.actions`), hideLabel: true, width: "w-14", cell: revokeAll },
  ];
  return (
    <MonitorTable
      data-users-grants=""
      columns={columns}
      minWidth="min-w-[32rem]"
      rows={groups}
      rowKey={groupKey}
      rowProps={(g) => ({ "data-users-grant-object": label(g) })}
      empty={t(`${U}.grants.empty`)}
    />
  );
}
