// Forms that build one PrincipalChange each. Nothing runs here: the change is
// handed to ChangeConfirm, which previews the SQL and executes it.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FormSelect } from "@/components/shared/FormSelect";
import { Pills } from "@/components/shared/Pills";
import { privilegeNames } from "@/lib/database/metadata";
import type { PrincipalChange, PrincipalInfo } from "@/lib/database/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { CheckOption, Field, InlineNotice, TextInput } from "../controls";
import { SchemaSelect, TableSelect } from "../SessionPicker";
import { ToolDialog } from "../ToolDialog";
import { nameProblem, passwordProblem, roleCandidates } from "./usersModel";

interface DialogProps {
  onSubmit: (change: PrincipalChange) => void;
  onClose: () => void;
}

function PasswordFields({
  password, repeat, onPassword, onRepeat,
}: {
  password: string;
  repeat: string;
  onPassword: (v: string) => void;
  onRepeat: (v: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t("database.tools.users.password")}>
        <TextInput type="password" autoComplete="new-password" value={password} onChange={(e) => onPassword(e.target.value)} />
      </Field>
      <Field label={t("database.tools.users.repeatPassword")}>
        <TextInput type="password" autoComplete="new-password" value={repeat} onChange={(e) => onRepeat(e.target.value)} />
      </Field>
    </div>
  );
}

export function CreatePrincipalDialog({ principals, onSubmit, onClose }: DialogProps & { principals: PrincipalInfo[] }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [role, setRole] = useState(false);
  const [canLogin, setCanLogin] = useState(true);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const nameIssue = name ? nameProblem(name, principals) : null;
  const passwordIssue = passwordProblem(password, repeat, false);
  const valid = !!name && !nameIssue && !passwordIssue;
  return (
    <ToolDialog
      icon="lucide:user-plus"
      title={t("database.tools.users.createTitle")}
      submitLabel={t("database.tools.users.reviewSql")}
      canSubmit={valid}
      onClose={onClose}
      onSubmit={() =>
        onSubmit({ kind: "create", name, role, canLogin, password: password || undefined })
      }
    >
      <Pills<"user" | "role">
        value={role ? "role" : "user"}
        onChange={(v) => {
          setRole(v === "role");
          setCanLogin(v === "user");
        }}
        options={[
          { value: "user", label: t("database.tools.users.kinds.user") },
          { value: "role", label: t("database.tools.users.kinds.role") },
        ]}
      />
      <Field label={t("database.tools.users.name")}>
        <TextInput autoFocus value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoComplete="off" />
      </Field>
      {nameIssue && <InlineNotice tone="error">{t(`database.tools.users.${nameIssue}`)}</InlineNotice>}
      <CheckOption checked={canLogin} onChange={setCanLogin} label={t("database.tools.users.canLogin")} />
      <PasswordFields password={password} repeat={repeat} onPassword={setPassword} onRepeat={setRepeat} />
      {passwordIssue && <InlineNotice tone="error">{t(`database.tools.users.${passwordIssue}`)}</InlineNotice>}
    </ToolDialog>
  );
}

export function PasswordDialog({ principal, onSubmit, onClose }: DialogProps & { principal: PrincipalInfo }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const issue = passwordProblem(password, repeat, true);
  return (
    <ToolDialog
      icon="lucide:key-round"
      title={t("database.tools.users.passwordTitle", { name: principal.name })}
      submitLabel={t("database.tools.users.reviewSql")}
      canSubmit={!issue}
      onClose={onClose}
      onSubmit={() => onSubmit({ kind: "password", name: principal.name, password })}
    >
      <PasswordFields password={password} repeat={repeat} onPassword={setPassword} onRepeat={setRepeat} />
      {issue && password && <InlineNotice tone="error">{t(`database.tools.users.${issue}`)}</InlineNotice>}
    </ToolDialog>
  );
}

export function MembershipDialog({
  principal, principals, onSubmit, onClose,
}: DialogProps & { principal: PrincipalInfo; principals: PrincipalInfo[] }) {
  const { t } = useTranslation();
  const candidates = roleCandidates(principals, principal);
  const [role, setRole] = useState(candidates[0]?.name ?? "");
  return (
    <ToolDialog
      icon="lucide:users"
      title={t("database.tools.users.addMembershipTitle", { name: principal.name })}
      submitLabel={t("database.tools.users.reviewSql")}
      canSubmit={!!role}
      onClose={onClose}
      onSubmit={() => onSubmit({ kind: "add-member", name: principal.name, role })}
    >
      {candidates.length ? (
        <Field label={t("database.tools.users.role")}>
          <FormSelect
            value={role}
            onChange={setRole}
            options={candidates.map((p) => ({ value: p.name, label: p.name }))}
            ariaLabel={t("database.tools.users.role")}
          />
        </Field>
      ) : (
        <InlineNotice tone="info">{t("database.tools.users.noRoles")}</InlineNotice>
      )}
    </ToolDialog>
  );
}

export function GrantDialog({
  session, principal, initialMode = "grant", onSubmit, onClose,
}: DialogProps & { session: WorkbenchSession; principal: PrincipalInfo; initialMode?: "grant" | "revoke" }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"grant" | "revoke">(initialMode);
  const [scope, setScope] = useState<"object" | "schema" | "database">("object");
  const [schema, setSchema] = useState(session.explorer.schema ?? "");
  const [table, setTable] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const privileges = useMemo(() => {
    try {
      return privilegeNames(session.engine);
    } catch {
      return [];
    }
  }, [session.engine]);
  const toggle = (name: string, on: boolean) =>
    setChosen((current) => (on ? [...current, name] : current.filter((p) => p !== name)));
  const objectReady = scope === "database" || (!!schema && (scope === "schema" || !!table));
  return (
    <ToolDialog
      icon="lucide:shield-check"
      title={t("database.tools.users.grantTitle", { name: principal.name })}
      submitLabel={t("database.tools.users.reviewSql")}
      canSubmit={chosen.length > 0 && objectReady}
      onClose={onClose}
      wide
      onSubmit={() =>
        onSubmit({
          kind: mode,
          name: principal.name,
          privileges: privileges.filter((p) => chosen.includes(p)),
          // "*" is the schema-wide target understood by principalStatements.
          object: scope === "database" ? null : { schema, name: scope === "schema" ? "*" : table },
        })
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Pills<"grant" | "revoke">
          value={mode}
          onChange={setMode}
          options={[
            { value: "grant", label: t("database.tools.users.grant") },
            { value: "revoke", label: t("database.tools.users.revoke") },
          ]}
        />
        <Pills<"object" | "schema" | "database">
          value={scope}
          onChange={setScope}
          options={[
            { value: "object", label: t("database.tools.users.onObject") },
            { value: "schema", label: t("database.tools.users.onSchema") },
            { value: "database", label: t("database.tools.users.onDatabase") },
          ]}
        />
      </div>
      {scope !== "database" && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("database.tools.common.schema")}>
            <SchemaSelect session={session} value={schema} onChange={(v) => { setSchema(v); setTable(""); }} ariaLabel={t("database.tools.common.schema")} />
          </Field>
          {scope === "object" && (
            <Field label={t("database.tools.common.table")}>
              <TableSelect session={session} schema={schema || null} value={table} onChange={setTable} includeViews ariaLabel={t("database.tools.common.table")} />
            </Field>
          )}
        </div>
      )}
      <Field label={t("database.tools.users.privileges")}>
        <div className="grid grid-cols-3 gap-x-3 gap-y-0.5 rounded-md border border-(--t-border) p-2">
          {privileges.map((p) => (
            <CheckOption key={p} checked={chosen.includes(p)} onChange={(on) => toggle(p, on)} label={<span className="font-mono text-xs">{p}</span>} />
          ))}
        </div>
      </Field>
    </ToolDialog>
  );
}
