import { invoke } from "@/lib/invoke";
import { unlockVaultIfNeeded } from "@/services/vault";
import { withLeaveLockSuppressed } from "@/services/leaveLockSuppression";
import type { Profile } from "./client";
import type { Environment } from "./types";

/** Library organisation for a saved connection. Validated by the backend. */
export interface ConnectionMeta {
  environment: Environment;
  /** CSS hex color (#rgb, #rgba, #rrggbb, #rrggbbaa) or "" for the environment default. */
  color: string;
  /** Sessions opened from this profile never write, whatever the caller asks for. */
  readOnly: boolean;
  /** Up to 256 characters, "" for none. */
  folder: string;
  /** Up to 32 tags of at most 64 characters. */
  tags: string[];
}

export const DEFAULT_CONNECTION_META: ConnectionMeta = {
  environment: "",
  color: "",
  readOnly: false,
  folder: "",
  tags: [],
};

export interface ConnectionDetails {
  id: string;
  revision: number;
  name: string;
  profile: Profile;
  sshHost: string;
  identityId: string | null;
  sqliteFile: string | null;
  /** Omitted when saving keeps the saved metadata. */
  meta?: ConnectionMeta;
}
export interface SavedConnection extends ConnectionDetails {
  scope: string;
  hasPassword: boolean;
  /** A client certificate key is stored in the vault (never sent to the UI). */
  hasClientKey: boolean;
  meta: ConnectionMeta;
}
export type PasswordChange =
  | { mode: "keep" | "forget" }
  | { mode: "set"; value: string };
/** Same modes as the password; "set" stores a PKCS#8 PEM client key. */
export type ClientKeyChange = PasswordChange;

type WireConnection = Omit<SavedConnection, "scope" | "meta" | "hasClientKey"> & {
  meta?: Partial<ConnectionMeta> | null;
  hasClientKey?: boolean;
};

function savedConnection(row: WireConnection, scope: string): SavedConnection {
  return {
    ...row,
    scope,
    hasClientKey: row.hasClientKey ?? false,
    meta: { ...DEFAULT_CONNECTION_META, ...(row.meta ?? {}) },
  };
}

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
        await invoke<WireConnection[]>("database_profiles", {
          scope,
        })
      ).map((row) => savedConnection(row, scope)),
    ),
  );
  return lists.flat().sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Saves a profile. `clientKeyChange` defaults to keeping a stored client key; the backend
 * refuses to keep secrets when the server, login or TLS settings changed.
 */
export async function saveConnection(
  scope: string,
  details: ConnectionDetails,
  change: PasswordChange,
  pickFile: boolean,
  clientKeyChange?: ClientKeyChange,
): Promise<SavedConnection | null> {
  await unlockVaultIfNeeded();
  const save = () =>
    invoke<WireConnection | null>("database_save_profile", {
      scope,
      details,
      change,
      pickFile,
      clientKeyChange: clientKeyChange ?? null,
    });
  const row = pickFile ? await withLeaveLockSuppressed(save) : await save();
  return row ? savedConnection(row, scope) : null;
}

export async function removeConnection({
  scope,
  id,
  revision,
}: SavedConnection) {
  await unlockVaultIfNeeded();
  await invoke("database_remove_profile", { saved: { scope, id, revision } });
}
