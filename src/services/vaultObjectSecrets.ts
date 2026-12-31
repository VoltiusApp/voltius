import i18n from "@/i18n";
import type { SshKey, SshKeyFormData, Identity, IdentityFormData } from "@/types";
import { useTeamVaultStateStore } from "@/stores/teamVaultStateStore";
import { usePendingTeamSecretUploadStore } from "@/stores/pendingTeamSecretUploadStore";
import { storeSecret, deleteSecret } from "@/services/vault";
import { readSecretAt, writeSecretAt, removeSecretAt, teamIdOfVault, reportUploadFailure } from "@/services/secretRouting";
import { toastSecretFailure } from "@/services/secretFailureToast";
import { secretKeysFor, teamBound, teamSecretKeysFor, type SecretObjectKind } from "@/services/teamVaultSecretKeys";
import { logFailure } from "@/lib/logger";
import { missingSecretRights } from "@/services/permissions";
import { permissionsMissingError } from "@/services/permissionsMissing";

const toastSecretError = (messageKey: string, error: unknown): void =>
  toastSecretFailure(i18n.t(messageKey, { error: error instanceof Error ? error.message : String(error) }));

/** Reports a failed withdrawal instead of throwing: the object has already moved, but the material is still readable where it was. */
async function withdrawOrWarn(withdrawal: Promise<void>): Promise<void> {
  try {
    await withdrawal;
  } catch (e) {
    toastSecretError("common.error.secretsLeftInSourceVault", e);
  }
}

/** A value whose team upload failed must survive locally until the retry; a personal source already is local. */
async function keptLocally(from: string | null, localKey: string, value: string): Promise<boolean> {
  if (from === null) return true;
  return writeSecretAt(null, localKey, value).then(
    () => true,
    (e) => {
      logFailure(`secret transfer local fallback ${localKey}`)(e);
      return false;
    },
  );
}

const transferCanRead = (fromTeamId: string | null): boolean =>
  fromTeamId === null || !useTeamVaultStateStore.getState().credentialsUnavailableByTeamId[fromTeamId];

async function transfer(keys: string[], fromVaultId: string, toVaultId: string): Promise<void> {
  const from = teamIdOfVault(fromVaultId);
  const to = teamIdOfVault(toVaultId);
  if (from === to) return;
  // A second factor never goes to a team; its personal copy stays where it is.
  const localKeys = keys.filter(teamBound);
  if (!transferCanRead(from)) {
    toastSecretError("common.error.secretsLeftInSourceVault", new Error(`${from}: credentials unavailable`));
    return;
  }

  const withdraw: string[] = [];
  const pendingUpload: string[] = [];
  let uploadError: unknown;
  let leftError: unknown;
  for (const localKey of localKeys) {
    const value = await readSecretAt(from, localKey).catch((e) => {
      logFailure(`secret transfer read ${localKey}`)(e);
      return null;
    });
    if (!value) continue;
    try {
      await writeSecretAt(to, localKey, value);
      withdraw.push(localKey);
    } catch (e) {
      logFailure(`secret transfer ${localKey}`)(e);
      if (to !== null && (await keptLocally(from, localKey, value))) {
        pendingUpload.push(localKey);
        if (from !== null) withdraw.push(localKey);
        uploadError ??= e;
      } else {
        leftError ??= e;
      }
    }
  }

  if (to !== null) {
    const uploads = usePendingTeamSecretUploadStore.getState();
    uploads.enqueue(to, pendingUpload);
    uploads.resolve(to, localKeys.filter((k) => !pendingUpload.includes(k)));
  }
  if (uploadError !== undefined) toastSecretError("common.error.secretsUploadPending", uploadError);
  if (leftError !== undefined) toastSecretError("common.error.secretsLeftInSourceVault", leftError);

  if (withdraw.length === 0) return;
  await withdrawOrWarn(Promise.all(withdraw.map((k) => removeSecretAt(from, k))).then(() => undefined));
}

export const transferSecrets = (kind: SecretObjectKind, id: string, fromVaultId: string, toVaultId: string) =>
  transfer(secretKeysFor(kind, id), fromVaultId, toVaultId);

export type SecretEdit = readonly [localKey: string, value: string | null];

async function applyEdits(
  edits: readonly SecretEdit[],
  store: (localKey: string, value: string) => Promise<void>,
  clear: (localKey: string) => Promise<void>,
): Promise<void> {
  for (const [localKey, value] of edits) {
    if (value !== null) await (value ? store(localKey, value) : clear(localKey));
  }
}

export async function createWithSecrets<T extends { id: string }>(
  create: () => Promise<T | null | undefined>,
  edits: (id: string) => readonly SecretEdit[],
  onCreated: (created: T) => void,
): Promise<void> {
  const created = await create();
  if (!created) return;
  // Announced before its secrets: a caller that never learns the id creates the object again on its next save.
  onCreated(created);
  await applyEdits(edits(created.id), storeSecret, async () => {});
}

async function assertSecretsMayLeave(object: { id: string; vault_id: string }): Promise<void> {
  const { canFromStoresAsync } = await import("@/services/permissionsFromStores");
  const missing = missingSecretRights(await canFromStoresAsync(), object);
  if (missing.length > 0) throw permissionsMissingError(missing);
}

export async function moveWithSecrets(
  kind: SecretObjectKind,
  current: { id: string; vault_id?: string | null },
  toVaultId: string | null | undefined,
  update: () => Promise<unknown>,
  edits: readonly SecretEdit[] = [],
): Promise<void> {
  const fromVaultId = current.vault_id ?? "personal";
  const destination = toVaultId ?? fromVaultId;
  const from = teamIdOfVault(fromVaultId);
  const to = teamIdOfVault(destination);
  if (from !== null && from !== to) await assertSecretsMayLeave({ id: current.id, vault_id: fromVaultId });
  const editsAtSource = from !== to && transferCanRead(from);
  // Edits land at the source so the transfer carries them: a queued retry must never upload an older value.
  if (editsAtSource) {
    await applyEdits(
      edits,
      (k, v) => writeSecretAt(from, k, v).catch(reportUploadFailure(`secret edit before move ${k}`)),
      (k) => removeSecretAt(from, k),
    );
  }
  // Queued before the update so a concurrent sweep of `to` never purges a copy not yet uploaded.
  const reserved = from === null && to !== null ? teamSecretKeysFor(kind, current.id) : [];
  const uploads = usePendingTeamSecretUploadStore.getState();
  if (to !== null) uploads.enqueue(to, reserved);
  try {
    await update();
  } catch (e) {
    if (to !== null) uploads.resolve(to, reserved);
    throw e;
  }
  await transferSecrets(kind, current.id, fromVaultId, destination);
  if (!editsAtSource) await applyEdits(edits, storeSecret, deleteSecret);
}

export const moveKeyToVault = (
  key: SshKey,
  vaultId: string,
  data: SshKeyFormData,
  updateKey: (id: string, data: SshKeyFormData) => Promise<unknown>,
) => moveWithSecrets("key", key, vaultId, () => updateKey(key.id, data));

export const moveIdentityToVault = (
  identity: Identity,
  vaultId: string,
  data: IdentityFormData,
  updateIdentity: (id: string, data: IdentityFormData) => Promise<unknown>,
) => moveWithSecrets("identity", identity, vaultId, () => updateIdentity(identity.id, data));
