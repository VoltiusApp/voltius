import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/types";
import type { DbPrincipal, DbPrincipalChange } from "@/services/database";
import { nameProblem, passwordProblem } from "@/lib/database/usersModel";
import { FormSelect } from "@/components/shared/FormSelect";
import { formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { ToolChoice, ToolOption } from "../shared/ToolFrame";
import { PasswordFields, TextField, UsersDialog, useConfirmStep, type DialogBase } from "./UsersDialog";
import { U } from "./usersParts";

export type CreateKind = "user" | "role" | "login" | "existing";

const KINDS: Record<DatabaseEngine, CreateKind[]> = {
  postgres: [], mysql: ["user", "role"], mariadb: ["user", "role"], mssql: ["login", "existing", "role"], sqlite: [],
};

const mysqlFamily = (engine: DatabaseEngine) => engine === "mysql" || engine === "mariadb";

export interface CreatePreset { kind: CreateKind; login: string | null }

export function CreatePrincipalDialog({ engine, principals, preset, ...base }: DialogBase & {
  engine: DatabaseEngine; principals: readonly DbPrincipal[]; preset?: CreatePreset;
}) {
  const { t } = useTranslation();
  const logins = principals.filter((p) => p.kind === "login").map((p) => p.id.name);
  const [kind, setKind] = useState<CreateKind>(preset?.kind ?? KINDS[engine][0] ?? "user");
  const [login, setLogin] = useState(preset?.login ?? logins[0] ?? "");
  const [name, setName] = useState(preset?.login ?? "");
  const [host, setHost] = useState("%");
  const [canLogin, setCanLogin] = useState(true);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const { confirm, review } = useConfirmStep(base);
  if (confirm) return confirm;

  const pg = engine === "postgres";
  const role = pg ? !canLogin : kind === "role";
  const hosted = mysqlFamily(engine) && (engine === "mysql" || !role);
  const takesPassword = pg ? canLogin : kind === "user" || kind === "login";
  const accountHost = hosted ? host.trim() || "%" : null;
  const existing = principals
    .filter((p) => (mysqlFamily(engine) ? p.id.host === accountHost : !(kind === "existing" && p.kind === "login")))
    .map((p) => p.id.name);
  const problem = nameProblem(name, existing, engine === "mssql")
    ?? (kind === "existing" && !login ? `${U}.problem.loginRequired` : null)
    ?? (takesPassword ? passwordProblem(password, repeat, !pg) : null);

  const change = (): DbPrincipalChange => ({
    kind: "create",
    name,
    host: accountHost,
    role,
    login: !role,
    password: takesPassword && password ? password : null,
    forLogin: kind === "existing" ? login : null,
  });

  const pickKind = (next: CreateKind) => {
    if (next === "existing" && !name) setName(login);
    setKind(next);
  };
  const pickLogin = (next: string) => {
    if (!name || name === login) setName(next);
    setLogin(next);
  };

  return (
    <UsersDialog
      data-users-dialog="create"
      mobile={base.mobile}
      title={t(`${U}.create.title`)}
      icon="lucide:user-plus"
      submitLabel={t(`${U}.review`)}
      problem={problem && t(problem)}
      onSubmit={() => review(change())}
      onClose={base.onClose}
    >
      {!pg && (
        <div role="radiogroup" aria-label={t(`${U}.create.kind`)} className={`flex flex-col py-1 ${CARD_PANE}`}>
          {KINDS[engine].map((k) => (
            <ToolChoice
              key={k}
              data-users-create-kind={k}
              checked={kind === k}
              label={t(`${U}.create.kindLabel.${k}`)}
              detail={t(`${U}.create.kindDetail.${k}`)}
              blocked={k === "existing" && !logins.length ? t(`${U}.create.noLogins`) : undefined}
              onPick={() => pickKind(k)}
            />
          ))}
        </div>
      )}
      {kind === "existing" && (
        <div>
          <span className={formLabelClass} style={formLabelStyle}>{t(`${U}.field.login`)}</span>
          <FormSelect
            ariaLabel={t(`${U}.field.login`)}
            title={t(`${U}.field.login`)}
            value={login}
            options={logins.map((l) => ({ value: l, label: l }))}
            onChange={pickLogin}
          />
        </div>
      )}
      <TextField data-users-name="" autoFocus={!base.mobile} label={t(`${U}.field.name`)} value={name} onChange={setName} />
      {hosted && <TextField data-users-host="" label={t(`${U}.field.host`)} placeholder="%" value={host} onChange={setHost} />}
      {pg && (
        <div className={CARD_PANE}>
          <ToolOption data-users-can-login="" checked={canLogin} label={t(`${U}.field.canLogin`)} hint={t(`${U}.field.canLoginHint`)} onChange={setCanLogin} />
        </div>
      )}
      {takesPassword && <PasswordFields optional={pg} password={password} repeat={repeat} onPassword={setPassword} onRepeat={setRepeat} />}
    </UsersDialog>
  );
}
