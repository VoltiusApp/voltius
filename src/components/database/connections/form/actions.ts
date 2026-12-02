// Save, connect and test for the connection form.
import i18n from "i18next";
import { connect, testConnection, type DatabaseSession } from "@/lib/database/client";
import { identityPassword } from "@/lib/database/identities";
import { saveConnection, type SavedConnection } from "@/lib/database/profiles";
import { ensureSshSession, openSavedConnection, sshHostName, type OpenStep } from "../openConnection";
import { hasClientKey } from "../meta";
import {
  clientKeyChangeOf,
  cleanProfile,
  detailsOf,
  enteredClientKey,
  passwordChangeOf,
  saveProblem,
  targetChanged,
  type FormDraft,
} from "./draft";

export type Progress = (step: OpenStep) => void;

function assertSavable(draft: FormDraft, editing: SavedConnection | null) {
  const problem = saveProblem(draft, editing);
  if (problem) throw new Error(i18n.t("database.connections.validation." + problem));
}

/** Saves the draft. Null when the user cancelled the SQLite file dialog. */
export async function saveDraft(draft: FormDraft, editing: SavedConnection | null): Promise<SavedConnection | null> {
  assertSavable(draft, editing);
  const sqlite = draft.profile.engine === "sqlite";
  return saveConnection(
    draft.scope,
    detailsOf(draft, editing),
    passwordChangeOf(draft),
    sqlite && (draft.pickFile || !editing?.sqliteFile),
    clientKeyChangeOf(draft),
  );
}

async function draftPassword(draft: FormDraft): Promise<string> {
  if (draft.profile.engine === "sqlite") return "";
  return draft.identity ? identityPassword(draft.scope, draft.identity) : draft.password;
}

async function draftRoute(draft: FormDraft, onProgress: Progress): Promise<string> {
  if (draft.profile.engine === "sqlite" || !draft.route) return "";
  onProgress({ kind: "ssh", host: sshHostName(draft.route) });
  return ensureSshSession(draft.route);
}

/** Opens a saved row with the password typed in the form (ignored when one is saved). */
export function openSavedDraft(row: SavedConnection, draft: FormDraft, onProgress: Progress): Promise<DatabaseSession> {
  return openSavedConnection(row, { password: draft.password, onProgress });
}

/** Connects without saving. Null when the SQLite file dialog was cancelled. */
export async function connectUnsaved(draft: FormDraft, onProgress: Progress): Promise<DatabaseSession | null> {
  const profile = cleanProfile(draft.profile);
  const password = await draftPassword(draft);
  const ssh = await draftRoute(draft, onProgress);
  onProgress({ kind: "database" });
  return connect(profile, password, ssh, !draft.meta.readOnly, undefined, {
    clientKeyPem: enteredClientKey(draft),
  });
}

/** Whether a test can use the saved password or client key of the edited profile. */
function usesSavedSecrets(draft: FormDraft, editing: SavedConnection | null): editing is SavedConnection {
  if (!editing || targetChanged(draft, editing)) return false;
  const savedPassword = editing.hasPassword && draft.remember && !draft.password && !draft.identity;
  const savedKey = hasClientKey(editing) && draft.clientKey.mode === "keep";
  return savedPassword || savedKey;
}

export async function testDraft(
  draft: FormDraft,
  editing: SavedConnection | null,
  onProgress: Progress,
): Promise<{ serverVersion: string; elapsedMs: number }> {
  const p = draft.profile;
  if (!p.host.trim() || !p.user.trim()) throw new Error(i18n.t("database.connections.validation.hostAndUser"));
  const keyProblem = saveProblem(draft, editing);
  if (keyProblem === "clientKey" || keyProblem === "clientKeyAgain")
    throw new Error(i18n.t("database.connections.validation." + keyProblem));
  const saved = usesSavedSecrets(draft, editing) ? editing : undefined;
  const password = await draftPassword(draft);
  const ssh = await draftRoute(draft, onProgress);
  onProgress({ kind: "database" });
  return testConnection(cleanProfile(p), password, ssh, saved, {
    clientKeyPem: enteredClientKey(draft),
  });
}
