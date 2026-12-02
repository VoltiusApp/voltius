// Right side of the users tool: flags, memberships and grants of one principal.
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { listGrants } from "@/lib/database/metadata";
import type { GrantInfo, PrincipalChange, PrincipalInfo } from "@/lib/database/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { Badge, InlineNotice, Section } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { ToolTable, type ToolColumn } from "../ToolTable";
import type { SortState } from "../tableSort";
import { errorMessage, trackedRead } from "../toolActions";
import { grantSortValue, revokeFor } from "./usersModel";
import { modKey } from "../keys";

export type DetailAction = "password" | "grant" | "member" | "drop";

export function PrincipalDetails({
  session, principal, reloadKey, onAction, onChange,
}: {
  session: WorkbenchSession;
  principal: PrincipalInfo;
  /** Bumped after a change so grants reload. */
  reloadKey: number;
  onAction: (action: DetailAction) => void;
  onChange: (change: PrincipalChange) => void;
}) {
  const { t } = useTranslation();
  const [grants, setGrants] = useState<GrantInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState | null>({ key: "object", descending: false });
  const writable = session.writable;

  const load = useCallback(async () => {
    setGrants(null);
    setError(null);
    try {
      setGrants(await trackedRead(session, t("database.tools.users.grants"), (ctx) => listGrants(ctx, principal.name)));
    } catch (e) {
      setError(errorMessage(e));
      setGrants([]);
    }
    // session identity changes with every status update; the id is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, principal.name, t]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const columns: ToolColumn<GrantInfo>[] = [
    { key: "privilege", label: t("database.tools.users.privilege"), width: "11rem", sortValue: (g) => grantSortValue(g, "privilege"), render: (g) => <span className="font-mono text-xs">{g.privilege}</span> },
    {
      key: "object", label: t("database.tools.users.object"), sortValue: (g) => grantSortValue(g, "object"),
      render: (g) => g.objectName || <span className="text-(--t-text-dim)">{t("database.tools.users.databaseWide")}</span>,
      title: (g) => g.objectName,
    },
    {
      key: "grantable", label: t("database.tools.users.grantable"), width: "7rem", sortValue: (g) => grantSortValue(g, "grantable"),
      render: (g) => (g.grantable ? <Icon icon="lucide:check" width={14} className="text-(--t-status-connected)" aria-label={t("database.tools.users.grantable")} /> : null),
    },
    {
      key: "revoke", label: "", width: "2.5rem",
      render: (g) => {
        const revoke = revokeFor(g);
        return (
          <span className="inline-flex -my-1">
            <ToolButton
              icon="lucide:x"
              tone="danger"
              iconSize={13}
              label={revoke ? t("database.tools.users.revoke") : t("database.tools.users.revokeManually")}
              disabled={!writable || !revoke}
              onClick={() => revoke && onChange(revoke)}
            />
          </span>
        );
      },
    },
  ];

  return (
    <div className="flex flex-col gap-3 p-3 min-h-0 h-full">
      <div className="flex flex-wrap items-center gap-2">
        <Icon icon={principal.kind === "role" ? "lucide:users" : "lucide:user"} width={18} className="text-(--t-accent)" />
        <h3 className="text-base font-semibold text-(--t-text-bright) mr-1">{principal.name}</h3>
        <Badge>{t(`database.tools.users.kinds.${principal.kind}`)}</Badge>
        {principal.superuser && <Badge tone="error">{t("database.tools.users.superuser")}</Badge>}
        <Badge tone={principal.canLogin ? "ok" : "neutral"}>
          {principal.canLogin ? t("database.tools.users.canLogin") : t("database.tools.users.noLogin")}
        </Badge>
        <div className="flex-1" />
        <ToolButton icon="lucide:key-round" label={t("database.tools.users.changePassword")} text={t("database.tools.users.changePassword")} disabled={!writable || !principal.canLogin} onClick={() => onAction("password")} />
        <ToolButton icon="lucide:shield-check" label={t("database.tools.users.grantRevoke")} text={t("database.tools.users.grantRevoke")} disabled={!writable} onClick={() => onAction("grant")} shortcut={modKey("G")} />
        <ToolButton icon="lucide:trash-2" tone="danger" label={t("database.tools.users.drop")} text={t("database.tools.users.drop")} disabled={!writable} onClick={() => onAction("drop")} />
      </div>

      <Section
        title={t("database.tools.users.memberOf")}
        actions={<ToolButton icon="lucide:plus" label={t("database.tools.users.addMembership")} disabled={!writable} onClick={() => onAction("member")} />}
      >
        <div className="flex flex-wrap gap-1.5 p-2">
          {principal.memberOf.length === 0 && <span className="text-xs text-(--t-text-dim) px-1">{t("database.tools.users.noMemberships")}</span>}
          {principal.memberOf.map((role) => (
            <span key={role} className="inline-flex items-center gap-1 pl-2 pr-0.5 h-6 rounded-md border border-(--t-border) bg-(--t-bg-input) text-xs">
              <Icon icon="lucide:users" width={12} className="text-(--t-text-dim)" />
              {role}
              <button
                type="button"
                disabled={!writable}
                aria-label={t("database.tools.users.removeMembership", { role })}
                title={t("database.tools.users.removeMembership", { role })}
                onClick={() => onChange({ kind: "remove-member", name: principal.name, role })}
                className="w-5 h-5 inline-flex items-center justify-center rounded hover:text-(--t-status-error) disabled:opacity-40"
              >
                <Icon icon="lucide:x" width={11} />
              </button>
            </span>
          ))}
        </div>
      </Section>

      <Section
        className="flex-1 min-h-48"
        title={t("database.tools.users.grantsCount", { n: grants?.length ?? 0 })}
        actions={<ToolButton icon="lucide:refresh-cw" label={t("database.shared.refresh")} onClick={() => void load()} />}
      >
        {error && <div className="p-2"><InlineNotice tone="error">{error}</InlineNotice></div>}
        <ToolTable
          ariaLabel={t("database.tools.users.grants")}
          columns={columns}
          rows={grants ?? []}
          rowKey={(g) => `${g.privilege}\u0000${g.objectName}`}
          sort={sort}
          onSortChange={setSort}
          emptyText={grants === null ? t("database.shared.loading") : t("database.tools.users.noGrants")}
        />
      </Section>
    </div>
  );
}
