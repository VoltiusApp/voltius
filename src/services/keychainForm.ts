import { findAnyKey, useKeyStore } from "@/stores/keyStore";
import { useIdentityStore } from "@/stores/identityStore";
import { identityTotpKey } from "@/services/teamVaultSecretKeys";
import { connectionToFormData } from "@/stores/connectionStore";
import { storeSecret, getSecret } from "@/services/vault";
import { reportUploadFailure } from "@/services/secretRouting";
import { moveWithSecrets, createWithSecrets, type SecretEdit } from "@/services/vaultObjectSecrets";
import type { AuthType, Connection, ConnectionFormData, Identity, IdentityFormData, SshKey, SshKeyFormData } from "@/types";

/** null leaves a half of the key as it was last saved. */
export type InlineKeyMaterial = { label?: string; privateKey: string | null; publicKey: string | null };

export async function saveKeyFromForm(
  editing: SshKey | null,
  data: SshKeyFormData,
  privateKey: string | null,
  publicKey: string | null,
  passphrase: string | null,
  fallbackVaultId: string,
  onCreated: (created: SshKey) => void,
): Promise<void> {
  const { saveKey, updateKey } = useKeyStore.getState();
  const edits = (id: string): SecretEdit[] => [
    [`key:${id}:private`, privateKey],
    [`key:${id}:public`, publicKey],
    [`key:${id}:passphrase`, passphrase],
  ];
  if (editing) return moveWithSecrets("key", editing, data.vault_id, () => updateKey(editing.id, data), edits(editing.id));
  await createWithSecrets(() => saveKey({ ...data, vault_id: data.vault_id ?? fallbackVaultId }), edits, onCreated);
}

/** `inlineKeyId` carries the key a previous autosave pass created, so repeated
 *  saves of one draft update that key instead of minting a new one. Picking another key ends that. */
export async function saveIdentityFromForm(
  editing: Identity | null,
  data: IdentityFormData,
  password: string | null,
  inlineKeyMaterial: InlineKeyMaterial | undefined,
  inlineKeyId: { current: string | null },
  fallbackVaultId: string,
  onCreated: (created: Identity) => void,
  totp: string | null = null,
): Promise<void> {
  const { saveIdentity, updateIdentity } = useIdentityStore.getState();
  let resolvedData = data;

  if (!inlineKeyMaterial) inlineKeyId.current = null;
  if (inlineKeyMaterial && (inlineKeyMaterial.privateKey || inlineKeyId.current)) {
    const { saveKey, updateKey } = useKeyStore.getState();
    const { label, privateKey, publicKey } = inlineKeyMaterial;
    const keyData: SshKeyFormData = { name: label || undefined, tags: [], vault_id: data.vault_id ?? editing?.vault_id ?? fallbackVaultId };
    const halves = (id: string): SecretEdit[] => [[`key:${id}:private`, privateKey || null], [`key:${id}:public`, publicKey]];
    const madeId = inlineKeyId.current;
    if (madeId) {
      // Through the move, as the identity may have changed vaults since the key was made.
      await moveWithSecrets("key", findAnyKey(madeId) ?? { id: madeId, vault_id: keyData.vault_id }, keyData.vault_id, () => updateKey(madeId, keyData), halves(madeId));
    } else {
      await createWithSecrets(() => saveKey(keyData), halves, (created) => { inlineKeyId.current = created.id; });
    }
    resolvedData = { ...data, key_id: inlineKeyId.current ?? undefined };
  }

  const edits = (id: string): SecretEdit[] => [[`identity:${id}:password`, password], [identityTotpKey(id), totp]];
  if (editing) {
    return moveWithSecrets("identity", editing, resolvedData.vault_id, () => updateIdentity(editing.id, resolvedData), edits(editing.id));
  }
  await createWithSecrets(
    () => saveIdentity({ ...resolvedData, vault_id: resolvedData.vault_id ?? fallbackVaultId }),
    edits,
    onCreated,
  );
}

export async function unlinkIdentityFromHost(
  identity: Identity,
  conn: Connection,
  updateConnection: (id: string, data: ConnectionFormData) => Promise<unknown>,
): Promise<void> {
  const password = await getSecret(`identity:${identity.id}:password`);
  const privateKey = identity.key_id ? await getSecret(`key:${identity.key_id}:private`) : null;
  const keepCached = reportUploadFailure("IdentityForm unlink");
  if (password) await storeSecret(`password:${conn.id}`, password).catch(keepCached);
  if (privateKey) await storeSecret(`key:${conn.id}`, privateKey).catch(keepCached);
  const authType: AuthType = privateKey ? "key" : "password";
  await updateConnection(conn.id, {
    ...connectionToFormData(conn),
    username: identity.username,
    auth_type: authType,
    identity_id: undefined,
    key_id: undefined,
    ssh_agent: undefined,
  });
}
