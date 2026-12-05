import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { DbPrincipal } from "@/services/database";
import { passwordProblem } from "@/lib/database/usersModel";
import { PasswordFields, UsersDialog, useConfirmStep, type DialogBase } from "./UsersDialog";
import { U, nameOf } from "./usersParts";

export function PasswordDialog({ principal, ...base }: DialogBase & { principal: DbPrincipal }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const { confirm, review } = useConfirmStep(base);
  if (confirm) return confirm;
  const problem = passwordProblem(password, repeat, true);
  return (
    <UsersDialog
      data-users-dialog="password"
      mobile={base.mobile}
      title={t(`${U}.password.title`, { name: nameOf(principal) })}
      icon="lucide:key-round"
      submitLabel={t(`${U}.review`)}
      problem={problem && t(problem)}
      onSubmit={() => review({ kind: "password", id: principal.id, principal: principal.kind, password })}
      onClose={base.onClose}
    >
      <PasswordFields password={password} repeat={repeat} onPassword={setPassword} onRepeat={setRepeat} />
    </UsersDialog>
  );
}
