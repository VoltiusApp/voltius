// Password manager entries as an import bundle: keys, hosts and identities, each
// tagged with an export id that says which entry it came from.

import { importedBundle, type ConnectionExport, type ExportBundle, type IdentityExport, type KeyExport } from "@/services/import-export/formats";
import { encodeStoredTotp, usableTotp } from "@/services/totpSecret";
import { detectKeyInfo } from "@/components/keychain/keyDetection";
import type { PmItem, PmManager, PmSecret } from "./api";

export type LinkedKind = "key" | "identity" | "connection";

export const eidOf = (manager: PmManager, itemId: string, kind: LinkedKind): string => `pm:${manager}:${itemId}:${kind}`;

/** Entries offered by default: SSH keys, servers, and logins that name a host. */
export function isSshCandidate(item: PmItem): boolean {
  return item.kind !== "login" || !!item.host;
}

export interface PickedEntry {
  manager: PmManager;
  item: PmItem;
  secret: PmSecret;
}

/** `personal`: the target vault is personal; only then does a TOTP secret go along (autofill off). */
export function toBundle(entries: PickedEntry[], personal: boolean): ExportBundle {
  const keys: KeyExport[] = [];
  const connections: ConnectionExport[] = [];
  const identities: IdentityExport[] = [];
  const totpOf = (s: PmSecret) => {
    const totp = personal ? usableTotp(s.totp) : null;
    return totp ? encodeStoredTotp({ secret: totp, autofill: false }) : undefined;
  };

  for (const { manager, item, secret } of entries) {
    if (item.kind === "sshKey") {
      if (!secret.privateKey) continue;
      keys.push({
        _eid: eidOf(manager, item.id, "key"),
        name: item.title,
        key_type: detectKeyInfo(secret.privateKey, secret.publicKey ?? "").type ?? undefined,
        tags: [],
        private_key: secret.privateKey,
        ...(secret.publicKey && { public_key: secret.publicKey }),
      });
      continue;
    }
    const host = secret.host ?? item.host;
    if (host) {
      connections.push({
        _eid: eidOf(manager, item.id, "connection"),
        name: item.title,
        host,
        port: secret.port ?? item.port ?? 22,
        username: secret.username ?? item.username ?? "",
        auth_type: "password",
        connection_type: "ssh",
        tags: [],
        ...(secret.password && { password: secret.password }),
        ...(totpOf(secret) && { totp: totpOf(secret) }),
      } as ConnectionExport);
      continue;
    }
    identities.push({
      _eid: eidOf(manager, item.id, "identity"),
      name: item.title,
      username: secret.username ?? item.username ?? "",
      tags: [],
      ...(secret.password && { password: secret.password }),
      ...(totpOf(secret) && { totp: totpOf(secret) }),
    });
  }
  return importedBundle({ keys, connections, identities });
}
