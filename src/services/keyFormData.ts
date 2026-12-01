import type { SshKey, SshKeyFormData } from "@/types";

/** Rebuilds a full SshKeyFormData from a stored key: `key_update` replaces
 *  rather than merges, so a partial payload must spread this. */
export function keyToFormData(k: SshKey): SshKeyFormData {
  return {
    name: k.name, key_type: k.key_type, certificate: k.certificate,
    tags: k.tags,
    folder_id: k.folder_id, vault_id: k.vault_id, pinned: k.pinned,
  };
}
