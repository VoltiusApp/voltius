import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/types";
import type { DbGrantObject, DbGrantObjectKind, DbPrincipal, DbPrivilegeSet } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { grantTargets, mysqlFamily, objectKey, objectLabel } from "@/lib/database/usersModel";
import { searchMatcher } from "@/utils/search";
import { schemaOf, useDbSession } from "@/stores/databaseStore";
import { FormSelect } from "@/components/shared/FormSelect";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { ToolOption } from "../shared/ToolFrame";
import { Field, TextField } from "@/components/shared/TextField";
import { UsersDialog, useConfirmStep, type DialogBase } from "./UsersDialog";
import { U, nameOf } from "./usersParts";

const FIND_FROM = 12;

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
  const choosesDatabase = database === null && mysqlFamily(engine);
  const [chosen, setChosen] = useState<string | null>(null);
  const scope = database ?? chosen;
  useLoadSchemas(sessionId, connected, [scope]);
  const sets = grantable.filter((s) => s.names.length);
  const usable = (kind: DbGrantObjectKind) => kind !== "database" || scope !== null || choosesDatabase;
  const [kind, setKind] = useState<DbGrantObjectKind>((sets.find((s) => usable(s.object)) ?? sets[0])?.object ?? "table");
  const [target, setTarget] = useState("");
  const [find, setFind] = useState("");
  const [privileges, setPrivileges] = useState<string[]>([]);
  const [grantOption, setGrantOption] = useState(false);
  const { confirm, review } = useConfirmStep(base);
  if (confirm) return confirm;

  const schema = session ? schemaOf(session, scope) : null;
  const names = sets.find((s) => s.object === kind)?.names ?? [];
  const targets = grantTargets(engine, kind, scope, schema?.tree ?? null);
  const fixed = kind === "database" && scope !== null;
  const picked = fixed ? targets[0] : targets.find((o) => objectKey(o) === target);
  const label = (o: DbGrantObject) => objectLabel(engine, o, t(`${U}.object.server`));
  const noDatabase = scope === null && (kind === "database" || mysqlFamily(engine));
  const matches = searchMatcher(find);
  const shown = targets.filter((o) => objectKey(o) === target || matches(label(o)));
  const problem = noDatabase ? t(`${U}.grant.${choosesDatabase ? "chooseDatabase" : "noDatabase"}`)
    : !picked ? t(`${U}.grant.chooseObject`)
      : privileges.length ? null : t(`${U}.grant.choosePrivilege`);

  const pickKind = (next: string) => {
    setKind(next as DbGrantObjectKind);
    setTarget("");
    setFind("");
    setPrivileges([]);
  };
  const pickDatabase = (next: string) => {
    setChosen(next);
    setTarget("");
    setFind("");
  };
  const toggle = (name: string, on: boolean) => setPrivileges((list) => (on ? [...list, name] : list.filter((p) => p !== name)));

  let objects: ReactNode;
  if (fixed || noDatabase) objects = <p data-users-grant-database="" className="text-sm text-(--t-text-primary)">{picked && !noDatabase ? label(picked) : problem}</p>;
  else if (schema?.error && !schema.tree) objects = <p role="alert" className="text-xs text-(--t-status-error)">{describeError(schema.error, t)}</p>;
  else if (!schema?.tree) objects = <p className="text-xs text-(--t-text-dim)">{t(`${U}.grant.loadingObjects`)}</p>;
  else if (!targets.length) objects = <p className="text-xs text-(--t-text-dim)">{t(`${U}.grant.noObjects`)}</p>;
  else {
    objects = (
      <div className="flex flex-col gap-1.5">
        {targets.length >= FIND_FROM && <TextField data-users-grant-find="" label={t(`${U}.grant.find`)} value={find} onChange={setFind} />}
        <FormSelect
          ariaLabel={t(`${U}.grant.object`)}
          title={t(`${U}.grant.object`)}
          value={target}
          options={[
            { value: "", label: t(`${U}.grant.${shown.length ? "chooseObject" : "noMatch"}`), disabled: true },
            ...shown.map((o) => ({ value: objectKey(o), label: label(o) })),
          ]}
          onChange={setTarget}
        />
      </div>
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
      {choosesDatabase && (
        <Field label={t(`${U}.objectKind.database`)}>
          <FormSelect
            ariaLabel={t(`${U}.objectKind.database`)}
            title={t(`${U}.objectKind.database`)}
            value={chosen ?? ""}
            options={[
              { value: "", label: t(`${U}.grant.chooseDatabase`), disabled: true },
              ...(session?.databases?.names ?? []).map((name) => ({ value: name, label: name })),
            ]}
            onChange={pickDatabase}
          />
        </Field>
      )}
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
