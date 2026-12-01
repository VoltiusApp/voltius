import { invoke } from "@/lib/invoke";
import { unlockVaultIfNeeded } from "@/services/vault";
import { withLeaveLockSuppressed } from "@/services/leaveLockSuppression";
import type { Profile } from "./client";

export interface ConnectionDetails {
  id: string;
  revision: number;
  name: string;
  profile: Profile;
  sshHost: string;
  identityId: string | null;
  sqliteFile: string | null;
}
export interface SavedConnection extends ConnectionDetails {
  scope: string;
  hasPassword: boolean;
}
export type PasswordChange =
  | { mode: "keep" | "forget" }
  | { mode: "set"; value: string };

export async function listConnections(
  selection: string,
): Promise<SavedConnection[]> {
  const ids: string[] = JSON.parse(selection);
  const scopes = ids.map((id) => JSON.stringify([id]));
  // Older releases stored a profile under the complete selection. Keep those entries usable.
  if (ids.length > 1) scopes.push(selection);
  await unlockVaultIfNeeded();
  const lists = await Promise.all(
    scopes.map(async (scope) =>
      (
        await invoke<Omit<SavedConnection, "scope">[]>("database_profiles", {
          scope,
        })
      ).map((row) => ({ ...row, scope })),
    ),
  );
  return lists.flat().sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveConnection(
  scope: string,
  details: ConnectionDetails,
  change: PasswordChange,
  pickFile: boolean,
) {
  await unlockVaultIfNeeded();
  const save = () =>
    invoke<Omit<SavedConnection, "scope"> | null>("database_save_profile", {
      scope,
      details,
      change,
      pickFile,
    });
  const row = pickFile ? await withLeaveLockSuppressed(save) : await save();
  return row ? { ...row, scope } : null;
}

export async function removeConnection({
  scope,
  id,
  revision,
}: SavedConnection) {
  await unlockVaultIfNeeded();
  await invoke("database_remove_profile", { saved: { scope, id, revision } });
}
