import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbPrincipal, DbPrincipalChange, DbUsersNote } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { changeBlocked, filterPrincipals, isRow, refOf, sortPrincipals, type PrincipalRef } from "@/lib/database/usersModel";
import { useUsers } from "@/stores/databaseUsersStore";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import { EmptyNote } from "../../shared/ResultStates";
import { IconOnlyButton } from "../../shared/IconOnlyButton";
import { ActionSheet } from "../../mobile/ActionSheet";
import { SMALL_BUTTON, ToolNote } from "../shared/ToolFrame";
import { ToolFailed } from "../shared/ToolOutcome";
import { toolDatabase } from "../shared/toolDatabase";
import type { ToolViewProps } from "../ToolTabView";
import { ChangeConfirm } from "./ChangeConfirm";
import { CreatePrincipalDialog, type CreatePreset } from "./CreatePrincipalDialog";
import { GrantDialog } from "./GrantDialog";
import { PasswordDialog } from "./PasswordDialog";
import { DetailHeader, PrincipalSections } from "./PrincipalDetail";
import { MobilePrincipalList, PrincipalList } from "./PrincipalList";
import { U, detailSubtitle, nameOf, principalChoices } from "./usersParts";

type Dialog =
  | { kind: "create"; preset?: CreatePreset }
  | { kind: "password" | "grant"; principal: DbPrincipal }
  | { kind: "confirm"; change: DbPrincipalChange };

const noteText = (t: TFunction, note: DbUsersNote) => t(`${U}.note.${note.kind}`, { ...note });

export function UsersTool({ sessionId, session, tab, connection, connected, layout }: ToolViewProps) {
  const { t } = useTranslation();
  const { overview, grants, grantsError, loading, error, prefs, select, setFilter, reload, statements, apply } = useUsers(sessionId, tab.id);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const mobile = layout === "mobile";
  const readOnly = !!connection.database?.read_only;
  const ctx = useMemo(() => ({ engine: session.engine, readOnly, connected }), [session.engine, readOnly, connected]);
  const runner = useMemo(() => ({ statements, apply }), [statements, apply]);
  const all = useMemo(() => overview?.principals ?? [], [overview]);
  const rows = useMemo(() => sortPrincipals(filterPrincipals(all, prefs.filter)), [all, prefs.filter]);
  const chosen = prefs.selected;
  const selected = chosen ? all.find(isRow(chosen)) : undefined;
  const blocked = changeBlocked(ctx);
  const createBlocked = blocked && t(blocked);
  const refreshBlocked = connected ? null : t("database.tools.reason.disconnected");
  const showDetail = mobile && detailOpen && !!selected;

  const close = () => setDialog(null);
  useBackInterceptor(showDetail, () => setDetailOpen(false));

  const open = (ref: PrincipalRef) => {
    void select(ref);
    if (mobile) setDetailOpen(true);
  };
  const doRefresh = () => {
    if (!refreshBlocked) void reload();
  };
  const choicesFor = (p: DbPrincipal) => principalChoices(t, p, ctx, {
    change: (change) => setDialog({ kind: "confirm", change }),
    password: () => setDialog({ kind: "password", principal: p }),
    addToDatabase: () => setDialog({ kind: "create", preset: { kind: "existing", login: p.id.name } }),
  });

  const list = {
    rows,
    filter: prefs.filter,
    empty: t(`${U}.empty.${prefs.filter.trim() ? "filtered" : "none"}`),
    createBlocked,
    refreshBlocked,
    loading,
    onFilter: setFilter,
    onCreate: () => setDialog({ kind: "create" }),
    onRefresh: doRefresh,
  };
  const sections = selected && (
    <PrincipalSections
      principal={selected}
      principals={all}
      grants={grants}
      grantsError={grantsError}
      grantable={overview?.grantable ?? []}
      ctx={ctx}
      mobile={mobile}
      onChange={(change) => setDialog({ kind: "confirm", change })}
      onGrant={() => setDialog({ kind: "grant", principal: selected })}
      onOpen={(ref) => void select(ref)}
      onRetryGrants={() => void select(refOf(selected))}
    />
  );

  let body: ReactNode;
  if (!overview) {
    body = error ? (
      <div data-users-failed className="p-4">
        <ToolFailed
          error={error}
          retry={<ToolbarButton icon="lucide:rotate-ccw" iconSize={14} label={t("database.tools.tryAgain")} className={SMALL_BUTTON} onClick={doRefresh} />}
        />
      </div>
    ) : <EmptyNote>{t(`${U}.loading`)}</EmptyNote>;
  } else if (mobile) {
    body = <MobilePrincipalList {...list} onOpen={open} />;
  } else {
    body = (
      <div className="flex flex-1 min-h-0">
        <div className="flex flex-col w-72 max-w-[40%] shrink-0 min-h-0 border-r border-r-(--t-border)">
          <PrincipalList {...list} selected={prefs.selected} onSelect={open} />
        </div>
        <div data-users-detail="" className="flex flex-col flex-1 min-w-0 min-h-0 gap-4 p-3 overflow-y-auto">
          {selected ? (
            <>
              <DetailHeader principal={selected} choices={choicesFor(selected)} />
              {sections}
            </>
          ) : <EmptyNote>{t(`${U}.choose`)}</EmptyNote>}
        </div>
      </div>
    );
  }

  const base = { mobile, connection, runner, onClose: close };
  return (
    <div data-db-users="" data-users-layout={layout} role="region" aria-label={t(`${U}.title`)} className="flex flex-col flex-1 min-h-0">
      {overview && error && <ToolNote warn role="alert" data-users-error="">{t(`${U}.refreshFailed`, { error: describeError(error, t) })}</ToolNote>}
      {overview?.notes.map((n) => <ToolNote key={n.kind} data-users-note={n.kind}>{noteText(t, n)}</ToolNote>)}
      <div className="flex flex-col flex-1 min-h-0">{body}</div>
      {showDetail && selected && (
        <div data-users-detail="" className="absolute inset-0 z-20 flex flex-col bg-(--t-bg-base)">
          <MobileScreenHeader title={nameOf(selected)} subtitle={detailSubtitle(t, selected)} onBack={() => setDetailOpen(false)}>
            <IconOnlyButton
              data-users-actions=""
              icon="lucide:ellipsis-vertical"
              size={20}
              label={t(`${U}.actions`)}
              aria-haspopup="menu"
              className="vt-icon-btn text-(--t-text-primary)"
              onClick={() => setSheet(true)}
            />
          </MobileScreenHeader>
          <div className="flex flex-col flex-1 min-h-0 gap-4 p-4 overflow-y-auto" style={{ overscrollBehavior: "contain" }}>{sections}</div>
        </div>
      )}
      {sheet && showDetail && selected && (
        <ActionSheet title={nameOf(selected)} attr="users-sheet-action" choices={choicesFor(selected)} onClose={() => setSheet(false)} />
      )}
      {dialog?.kind === "confirm" && <ChangeConfirm change={dialog.change} connection={connection} runner={runner} mobile={mobile} onCancel={close} onDone={close} />}
      {dialog?.kind === "password" && <PasswordDialog principal={dialog.principal} {...base} />}
      {dialog?.kind === "grant" && (
        <GrantDialog
          engine={session.engine}
          principal={dialog.principal}
          grantable={overview?.grantable ?? []}
          sessionId={sessionId}
          database={toolDatabase(session, tab)}
          connected={connected}
          {...base}
        />
      )}
      {dialog?.kind === "create" && <CreatePrincipalDialog engine={session.engine} principals={all} preset={dialog.preset} {...base} />}
    </div>
  );
}
