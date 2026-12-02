// Users & privileges: principal list on the left, details on the right. Every
// change is built by a dialog and executed through ChangeConfirm.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/shared/EmptyState";
import { listPrincipals } from "@/lib/database/metadata";
import type { PrincipalChange, PrincipalInfo } from "@/lib/database/types";
import { Badge, InlineNotice, TextInput } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { handleKeys, modKey } from "../keys";
import { ToolFrame } from "../ToolFrame";
import { errorMessage, trackedRead } from "../toolActions";
import type { ToolProps } from "../toolParams";
import { ChangeConfirm } from "./ChangeConfirm";
import { PrincipalDetails, type DetailAction } from "./PrincipalDetails";
import { CreatePrincipalDialog, GrantDialog, MembershipDialog, PasswordDialog } from "./PrincipalDialogs";
import { filterPrincipals } from "./usersModel";

type Dialog = "create" | DetailAction | null;

export function UsersTool({ session }: ToolProps) {
  const { t } = useTranslation();
  const [principals, setPrincipals] = useState<PrincipalInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [change, setChange] = useState<PrincipalChange | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const filterRef = useRef<HTMLInputElement>(null);
  const supported = session.engine !== "sqlite";

  const load = useCallback(async () => {
    try {
      const list = await trackedRead(session, t("database.tools.users.title"), listPrincipals);
      setPrincipals(list);
      setError(null);
      setSelected((current) => (current && list.some((p) => p.name === current) ? current : (list[0]?.name ?? null)));
    } catch (e) {
      setError(errorMessage(e));
      setPrincipals((current) => current ?? []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, t]);

  useEffect(() => {
    if (supported) void load();
  }, [supported, load]);

  const visible = useMemo(() => filterPrincipals(principals ?? [], filter), [principals, filter]);
  const current = principals?.find((p) => p.name === selected) ?? null;

  if (!supported)
    return (
      <EmptyState
        icon="lucide:users"
        title={t("database.tools.users.sqliteTitle")}
        body={t("database.tools.users.sqliteBody")}
      />
    );

  const propose = (next: PrincipalChange) => {
    setDialog(null);
    setChange(next);
  };
  const onAction = (action: DetailAction) => {
    if (action === "drop" && current) propose({ kind: "drop", name: current.name });
    else setDialog(action);
  };
  const afterChange = () => {
    const dropped = change?.kind === "drop" ? change.name : null;
    setChange(null);
    if (dropped) setSelected(null);
    setReloadKey((k) => k + 1);
    void load();
  };

  const moveSelection = (delta: number) => {
    const index = visible.findIndex((p) => p.name === selected);
    const next = visible[Math.max(0, Math.min(visible.length - 1, index + delta))];
    if (next) setSelected(next.name);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "F5" }, run: () => void load() },
      { spec: { key: "f", mod: true }, run: () => filterRef.current?.focus() },
      { spec: { key: "n", mod: true }, when: session.writable, run: () => setDialog("create") },
      { spec: { key: "g", mod: true }, when: session.writable && !!current, run: () => setDialog("grant") },
      { spec: { key: "ArrowDown" }, plain: true, run: () => moveSelection(1) },
      { spec: { key: "ArrowUp" }, plain: true, run: () => moveSelection(-1) },
    ]);

  return (
    <ToolFrame
      icon="lucide:users"
      title={t("database.tools.users.title")}
      subtitle={session.serverVersion}
      error={error}
      onDismissError={() => setError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      actions={
        <>
          <ToolButton icon="lucide:user-plus" label={t("database.tools.users.create")} text={t("database.tools.users.create")} shortcut={modKey("N")} disabled={!session.writable} onClick={() => setDialog("create")} />
          <ToolButton icon="lucide:refresh-cw" label={t("database.shared.refresh")} shortcut="F5" onClick={() => void load()} />
        </>
      }
    >
      {!session.writable && <div className="px-3 pt-2"><InlineNotice tone="warning">{t("database.tools.common.readOnlySession")}</InlineNotice></div>}
      <div className="flex-1 min-h-0 flex">
        <aside className="w-72 shrink-0 flex flex-col border-r border-(--t-border)">
          <div className="p-2 border-b border-(--t-border)">
            <TextInput
              ref={filterRef}
              icon="lucide:search"
              className="w-full"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("database.tools.users.filter")}
              aria-label={t("database.tools.users.filter")}
            />
          </div>
          <ul role="listbox" aria-label={t("database.tools.users.title")} className="flex-1 min-h-0 overflow-auto py-1">
            {principals === null && <li className="px-3 py-2 text-xs text-(--t-text-dim)">{t("database.shared.loading")}</li>}
            {visible.map((p) => (
              <li key={p.name} role="option" aria-selected={p.name === selected}>
                <button
                  type="button"
                  onClick={() => setSelected(p.name)}
                  className={`w-full flex items-center gap-2 px-3 h-[1.867rem] text-left text-sm ${p.name === selected ? "bg-(--t-bg-card-hover) text-(--t-text-bright)" : "hover:bg-(--t-bg-card-hover)"}`}
                >
                  <Icon icon={p.kind === "role" ? "lucide:users" : "lucide:user"} width={14} className={p.canLogin ? "text-(--t-accent)" : "text-(--t-text-dim)"} />
                  <span className="flex-1 truncate">{p.name}</span>
                  {p.superuser && <Badge tone="error">{t("database.tools.users.superuserShort")}</Badge>}
                </button>
              </li>
            ))}
          </ul>
          <p className="px-3 py-1.5 text-xs text-(--t-text-dim) border-t border-(--t-border)">
            {t("database.tools.users.count", { n: principals?.length ?? 0 })}
          </p>
        </aside>
        <main className="flex-1 min-w-0 min-h-0 overflow-auto">
          {current ? (
            <PrincipalDetails session={session} principal={current} reloadKey={reloadKey} onAction={onAction} onChange={propose} />
          ) : (
            <EmptyState size="section" icon="lucide:user-search" title={t("database.tools.users.selectPrincipal")} />
          )}
        </main>
      </div>

      {dialog === "create" && <CreatePrincipalDialog principals={principals ?? []} onSubmit={propose} onClose={() => setDialog(null)} />}
      {dialog === "password" && current && <PasswordDialog principal={current} onSubmit={propose} onClose={() => setDialog(null)} />}
      {dialog === "member" && current && <MembershipDialog principal={current} principals={principals ?? []} onSubmit={propose} onClose={() => setDialog(null)} />}
      {dialog === "grant" && current && <GrantDialog session={session} principal={current} onSubmit={propose} onClose={() => setDialog(null)} />}
      {change && <ChangeConfirm session={session} change={change} onDone={afterChange} onCancel={() => setChange(null)} />}
    </ToolFrame>
  );
}
