import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/types";
import type { DbGrant, DbPrincipal, DbPrincipalChange } from "@/services/database";
import { groupGrants, objectLabel, type GrantGroup } from "@/lib/database/usersModel";
import { EmptyNote } from "../../shared/ResultStates";
import { MonitorTable, RowCard, type MonitorColumn } from "../monitor/monitorParts";
import { BlockedButton, Chip, ICON_BUTTON, U } from "./usersParts";

const groupKey = (g: GrantGroup) => JSON.stringify(g.object);

const Note = ({ text }: { text: string }) => <div className="py-6"><EmptyNote>{text}</EmptyNote></div>;

function GrantChip({ grant, revokeBlocked, onRevoke }: { grant: DbGrant; revokeBlocked?: string; onRevoke: () => void }) {
  const { t } = useTranslation();
  const state = grant.state === "granted" ? "" : ` · ${t(`${U}.grantState.${grant.state}`)}`;
  return (
    <Chip
      data-users-grant={grant.privilege}
      data-users-grant-state={grant.state}
      label={`${grant.privilege}${state}`}
      title={grant.state === "granted" ? undefined : t(`${U}.grantStateTip.${grant.state}`)}
      removeLabel={t(`${U}.action.revokeOne`, { privilege: grant.privilege })}
      removeBlocked={revokeBlocked}
      onRemove={onRevoke}
    />
  );
}

export function PrincipalGrants({ engine, principal, grants, revokeBlocked, mobile, onChange }: {
  engine: DatabaseEngine;
  principal: DbPrincipal;
  grants: DbGrant[] | null;
  revokeBlocked?: string;
  mobile: boolean;
  onChange: (change: DbPrincipalChange) => void;
}) {
  const { t } = useTranslation();
  if (!grants) return <Note text={t(`${U}.grants.loading`)} />;
  const groups = groupGrants(grants);
  const label = (g: GrantGroup) => objectLabel(engine, g.object, t(`${U}.object.server`));
  const revoke = (g: GrantGroup, privileges: string[]) => onChange({ kind: "revoke", id: principal.id, object: g.object, privileges });
  const object = (g: GrantGroup) => (
    <span className="flex flex-col min-w-0">
      <span className="truncate font-mono text-xs text-(--t-text-primary)" title={label(g)}>{label(g)}</span>
      <span className="text-xs text-(--t-text-dim)">{t(`${U}.objectKind.${g.object.kind}`)}</span>
    </span>
  );
  const chips = (g: GrantGroup) => (
    <span className="flex flex-wrap gap-1 min-w-0">
      {g.grants.map((grant) => (
        <GrantChip key={`${grant.privilege}:${grant.state}`} grant={grant} revokeBlocked={revokeBlocked} onRevoke={() => revoke(g, [grant.privilege])} />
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
      className={ICON_BUTTON}
      blocked={revokeBlocked}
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
    { key: "actions", label: t(`${U}.grants.actions`), width: "w-16", cell: revokeAll },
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
