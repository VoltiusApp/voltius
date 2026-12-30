import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Connection, LoginScript } from "@/types";
import type { StoredSecretsState } from "@/hooks/useStoredSecrets";
import { isBlankLoginScript, loginScriptIssue } from "@/services/loginScripts";
import { decodeLoginSecrets, encodeLoginSecrets, type LoginSecrets } from "@/services/loginSecrets";
import { resolveTeamIdForVaultId } from "@/services/teamVaultSecrets";
import { SlideOver } from "@/components/shared/slideOver";
import { DrillInRow } from "./formShared";
import LoginScriptsPanel, { type LoginScriptsProtocol } from "./LoginScriptsPanel";

export interface LoginScriptsField {
  scripts: LoginScript[];
  secrets: LoginSecrets;
  /** The rows to save, without blank ones; undefined when none is left. */
  toSave: LoginScript[] | undefined;
  valid: boolean;
  open: boolean;
  /** These secrets stay personal: a team vault doesn't take them. */
  teamVault: boolean;
  setScripts: (scripts: LoginScript[]) => void;
  setSecret: (scriptId: string, secret: string) => void;
  setOpen: (open: boolean) => void;
  /** Takes the stored secrets, for `useStoredSecrets`. */
  loadSecrets: (stored: string | undefined) => void;
  secretsReady: (state: StoredSecretsState) => boolean;
  /** What to save: null leaves the stored value alone, "" removes it. */
  editedSecrets: (state: StoredSecretsState) => string | null;
}

/** The automatic answers a host form keeps and submits. */
export function useLoginScriptsField(initial: Connection | undefined, vaultId: string): LoginScriptsField {
  const [scripts, setScripts] = useState(initial?.login_scripts ?? []);
  const [secrets, setSecrets] = useState<LoginSecrets>(new Map());
  const [loaded, setLoaded] = useState(!initial);
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const secretsDirty = useRef(false);
  const stored = useRef("");
  const teamVault = resolveTeamIdForVaultId(vaultId) !== null;
  const filled = scripts.filter((s) => !isBlankLoginScript(s));
  // All secrets are one value, so saving before it was read would drop the others.
  const secretsReady = (state: StoredSecretsState) => loaded && state === "ok" && !teamVault;
  return {
    scripts,
    secrets,
    toSave: filled.length > 0 ? filled : undefined,
    valid: scripts.every((s) => loginScriptIssue(s) === null),
    open,
    teamVault,
    setScripts: (updated) => {
      touched.current = true;
      setScripts(updated);
    },
    setSecret: (scriptId, secret) => {
      touched.current = true;
      secretsDirty.current = true;
      setSecrets((prev) => new Map(prev).set(scriptId, secret));
    },
    setOpen,
    loadSecrets: (value) => {
      setLoaded(true);
      if (value === undefined || secretsDirty.current) return;
      stored.current = value;
      setSecrets(decodeLoginSecrets(value));
    },
    secretsReady,
    editedSecrets: (state) => {
      if (!secretsReady(state) || !touched.current) return null;
      const edited = encodeLoginSecrets(scripts, secrets);
      return edited || stored.current || secretsDirty.current ? edited : null;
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
        secretsNote={field.teamVault ? "secretTeam" : storedSecrets === "ok" ? undefined : "secretUnavailable"}
        onBack={() => field.setOpen(false)}
      />
    </SlideOver>
  );
}
