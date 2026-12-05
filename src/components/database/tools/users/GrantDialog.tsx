import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/types";
import type { DbGrantObject, DbGrantObjectKind, DbPrincipal, DbPrivilegeSet } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { grantTargets, objectLabel } from "@/lib/database/usersModel";
import { schemaOf, useDbSession } from "@/stores/databaseStore";
import { FormSelect } from "@/components/shared/FormSelect";
import { formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { ToolOption } from "../shared/ToolFrame";
import { UsersDialog, useConfirmStep, type DialogBase } from "./UsersDialog";
import { U, nameOf } from "./usersParts";

const targetKey = (o: DbGrantObject) => JSON.stringify([o.schema, o.name, o.detail]);

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <span className={formLabelClass} style={formLabelStyle}>{label}</span>
      {children}
    </div>
  );
}

export function GrantDialog({ engine, principal, grantable, sessionId, database, connected, ...base }: DialogBase & {
  engine: DatabaseEngine;
  principal: DbPrincipal;
  grantable: readonly DbPrivilegeSet[];
  sessionId: string;
  database: string | null;
  connected: boolean;
}) {
  const { t } = useTranslation();
  const session = useDbSession(sessionId);
  useLoadSchemas(sessionId, connected, [database]);
  const sets = grantable.filter((s) => s.names.length);
  const usable = (kind: DbGrantObjectKind) => kind !== "database" || database !== null;
  const [kind, setKind] = useState<DbGrantObjectKind>((sets.find((s) => usable(s.object)) ?? sets[0])?.object ?? "table");
  const [target, setTarget] = useState("");
  const [privileges, setPrivileges] = useState<string[]>([]);
  const [grantOption, setGrantOption] = useState(false);
  const { confirm, review } = useConfirmStep(base);
  if (confirm) return confirm;

  const schema = session ? schemaOf(session, database) : null;
  const names = sets.find((s) => s.object === kind)?.names ?? [];
  const targets = grantTargets(engine, kind, database, schema?.tree ?? null);
  const picked = kind === "database" ? targets[0] : targets.find((o) => targetKey(o) === target);
  const label = (o: DbGrantObject) => objectLabel(engine, o, t(`${U}.object.server`));
  const noDatabase = database === null && (kind === "database" || engine === "mysql" || engine === "mariadb");
  const problem = noDatabase ? t(`${U}.grant.noDatabase`)
    : !picked ? t(`${U}.grant.chooseObject`)
      : privileges.length ? null : t(`${U}.grant.choosePrivilege`);

  const pickKind = (next: string) => {
    setKind(next as DbGrantObjectKind);
    setTarget("");
    setPrivileges([]);
  };
  const toggle = (name: string, on: boolean) => setPrivileges((list) => (on ? [...list, name] : list.filter((p) => p !== name)));

  let objects: ReactNode;
  if (kind === "database" || noDatabase) objects = <p data-users-grant-database="" className="text-sm text-(--t-text-primary)">{picked && !noDatabase ? label(picked) : problem}</p>;
  else if (schema?.error && !schema.tree) objects = <p role="alert" className="text-xs text-(--t-status-error)">{describeError(schema.error, t)}</p>;
  else if (!schema?.tree) objects = <p className="text-xs text-(--t-text-dim)">{t(`${U}.grant.loadingObjects`)}</p>;
  else if (!targets.length) objects = <p className="text-xs text-(--t-text-dim)">{t(`${U}.grant.noObjects`)}</p>;
  else {
    objects = (
      <FormSelect
        ariaLabel={t(`${U}.grant.object`)}
        title={t(`${U}.grant.object`)}
        value={target}
        options={[
          { value: "", label: t(`${U}.grant.chooseObject`), disabled: true },
          ...targets.map((o) => ({ value: targetKey(o), label: label(o) })),
        ]}
        onChange={setTarget}
      />
    );
  }

  return (
    <UsersDialog
      data-users-dialog="grant"
      mobile={base.mobile}
      title={t(`${U}.grant.title`, { name: nameOf(principal) })}
      icon="lucide:shield-plus"
      submitLabel={t(`${U}.review`)}
      problem={problem}
      onSubmit={() => {
        if (picked) review({ kind: "grant", id: principal.id, object: picked, privileges, grantOption });
      }}
      onClose={base.onClose}
    >
      <Field label={t(`${U}.grant.kind`)}>
        <FormSelect
          ariaLabel={t(`${U}.grant.kind`)}
          title={t(`${U}.grant.kind`)}
          value={kind}
          options={sets.map((s) => ({
            value: s.object,
            label: t(`${U}.objectKind.${s.object}`),
            disabled: !usable(s.object),
            disabledTitle: usable(s.object) ? undefined : t(`${U}.grant.noDatabase`),
          }))}
          onChange={pickKind}
        />
      </Field>
      <Field label={t(`${U}.grant.object`)}>{objects}</Field>
      <Field label={t(`${U}.grant.privileges`)}>
        <div data-users-privileges="" className={`grid grid-cols-2 py-1 ${CARD_PANE}`}>
          {names.map((name) => (
            <ToolOption key={name} data-users-privilege={name} className="py-1.5!" checked={privileges.includes(name)} label={name} onChange={(on) => toggle(name, on)} />
          ))}
        </div>
      </Field>
      <div className={CARD_PANE}>
        <ToolOption data-users-grant-option="" checked={grantOption} label={t(`${U}.grant.withGrantOption`)} hint={t(`${U}.grant.withGrantOptionHint`)} onChange={setGrantOption} />
      </div>
    </UsersDialog>
  );
}
