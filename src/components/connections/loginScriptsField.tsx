import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Connection, LoginScript } from "@/types";
import type { StoredSecretsState } from "@/hooks/useStoredSecrets";
import { loginScriptFields, loginScriptIssue, savedLoginScripts } from "@/services/loginScripts";
import { decodeLoginSecrets, encodeLoginSecrets, type LoginSecrets } from "@/services/loginSecrets";
import { loginSecretsKey } from "@/services/teamVaultSecretKeys";
import { resolveTeamIdForVaultId } from "@/services/teamVaultSecrets";
import { useSecretsRevisionStore } from "@/stores/secretsRevisionStore";
import { SlideOver } from "@/components/shared/slideOver";
import { DrillInRow } from "./formShared";
import LoginScriptsPanel, { type LoginScriptsProtocol } from "./LoginScriptsPanel";

export interface LoginScriptsField {
  scripts: LoginScript[];
  secrets: LoginSecrets;
  /** The fields to save the rows in, without blank ones. */
  toSave: ReturnType<typeof loginScriptFields>;
  /** Whether any row is left to save. */
  answers: boolean;
  valid: boolean;
  open: boolean;
  /** These secrets stay personal: a team vault doesn't take them. */
  teamVault: boolean;
  /** Where the stored secrets are, for `useStoredSecrets`; null when the host has none to read. */
  secretsKey: string | null;
  setScripts: (scripts: LoginScript[]) => void;
  setSecret: (scriptId: string, secret: string) => void;
  setOpen: (open: boolean) => void;
  /** Takes the stored secrets, from `useStoredSecrets`. */
  loadSecrets: (stored: string | undefined) => void;
  secretsReady: (state: StoredSecretsState) => boolean;
  /** What to save: null leaves the stored value alone, "" removes it. */
  editedSecrets: (state: StoredSecretsState) => string | null;
  /** Follows the save of what `editedSecrets` returned. Once it went through, a sync may replace those edits. */
  trackSave: (submitted: string | null, result: void | Promise<void>) => Promise<void>;
}

const NO_SECRETS: LoginSecrets = new Map();

/** The automatic answers a host form keeps and submits. All their secrets are one stored value, so it is
 *  only saved while the rest of it is known. */
export function useLoginScriptsField(initial: Connection | undefined, vaultId: string): LoginScriptsField {
  const [scripts, setScripts] = useState(() => savedLoginScripts(initial));
  // A host created in this form has only the secrets typed here.
  const [createdHere] = useState(!initial);
  // What was read under which key; null for a value this version can't read.
  const [stored, setStored] = useState<{ key: string | null; secrets: LoginSecrets | null }>();
  // Kept apart from the stored ones, so that a sync can still change those not edited here.
  // `change` is the count of `changes` each was made at.
  const [edits, setEdits] = useState<ReadonlyMap<string, { secret: string; change: number }>>(new Map());
  const [open, setOpen] = useState(false);
  // How often the answers or their secrets were changed here, and how many of those changes are saved.
  const [changes, setChanges] = useState(0);
  const savedChanges = useRef(0);
  const touch = () => setChanges((n) => n + 1);

  const inTeam = (id: string | null | undefined) => resolveTeamIdForVaultId(id) !== null;
  const teamVault = inTeam(vaultId);
  // While the host is saved in a team vault its secrets can't be read. Saving it to a personal one
  // changes the key, which has them read then. For any protocol, as the user can switch to SSH later.
  const secretsKey = initial && !inTeam(initial.vault_id) ? loginSecretsKey(initial.id) : null;
  const known = stored && stored.key === secretsKey ? stored.secrets : createdHere ? NO_SECRETS : null;
  const merged = new Map(known ?? NO_SECRETS);
  for (const [id, { secret }] of edits) merged.set(id, secret);
  // The host forms save again whenever this changes, so reading back the same secrets must not change it.
  // A new key does: an edit not saved under the old one still has to be.
  const content = JSON.stringify([...merged].filter(([, secret]) => secret).sort());
  const secrets = useMemo<LoginSecrets>(() => new Map(JSON.parse(content) as [string, string][]), [content, secretsKey]);
  const secretsReady = (state: StoredSecretsState) =>
    known !== null && state === "ok" && !teamVault && (!initial || secretsKey !== null);
  const toSave = loginScriptFields(scripts);

  return {
    scripts,
    secrets,
    toSave,
    answers: savedLoginScripts(toSave).length > 0,
    valid: scripts.every((s) => loginScriptIssue(s) === null),
    open,
    teamVault,
    secretsKey,
    setScripts: (updated) => {
      touch();
      setScripts(updated);
    },
    setSecret: (scriptId, secret) => {
      touch();
      setEdits((prev) => new Map(prev).set(scriptId, { secret, change: changes + 1 }));
    },
    setOpen,
    loadSecrets: (value) => {
      // Absent when nothing is stored, and also when it couldn't be read, which `StoredSecretsState` says.
      setStored({ key: secretsKey, secrets: decodeLoginSecrets(value) });
      // A saved edit is part of the stored value by now, or another device has changed it since.
      const upTo = savedChanges.current;
      setEdits((prev) => new Map([...prev].filter(([, { change }]) => change > upTo)));
    },
    secretsReady,
    editedSecrets: (state) => {
      if (!secretsReady(state) || changes <= savedChanges.current) return null;
      const edited = encodeLoginSecrets(scripts, secrets);
      return edited || edits.size > 0 || known?.size ? edited : null;
    },
    trackSave: async (submitted, result) => {
      await result;
      if (submitted === null) return;
      savedChanges.current = Math.max(savedChanges.current, changes);
      // Has the form read what it saved, so that it notices any later change, even one back to the value it opened with.
      useSecretsRevisionStore.getState().bump();
    },
  };
}

export function LoginScriptsRow({ field }: { field: LoginScriptsField }) {
  const { t } = useTranslation();
  const issue = field.scripts.map(loginScriptIssue).find((i) => i !== null);
  return (
    <DrillInRow
      icon="lucide:scroll-text"
      label={t("connections.loginScripts.title")}
      count={field.scripts.length}
      value={issue ? t(`connections.loginScripts.issue.${issue}`) : undefined}
      onClick={() => field.setOpen(true)}
    />
  );
}

/** Slides over the whole form, so it goes beside the form's shell, not inside it. */
export function LoginScriptsSlideOver({ field, protocol, storedSecrets, markDirty }: {
  field: LoginScriptsField;
  protocol: LoginScriptsProtocol;
  storedSecrets: StoredSecretsState;
  markDirty: () => void;
}) {
  return (
    <SlideOver open={field.open}>
      <LoginScriptsPanel
        protocol={protocol}
        scripts={field.scripts}
        onChange={(updated) => { markDirty(); field.setScripts(updated); }}
        secrets={field.secrets}
        onSecret={(id, secret) => { markDirty(); field.setSecret(id, secret); }}
        secretsReady={field.secretsReady(storedSecrets)}
        secretsNote={field.teamVault ? "secretTeam" : field.secretsReady(storedSecrets) ? undefined : "secretUnavailable"}
        onBack={() => field.setOpen(false)}
      />
    </SlideOver>
  );
}
