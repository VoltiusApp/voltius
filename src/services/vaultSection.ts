// The `vaults` settings section: rows merged one by one, see `syncedRows`.

import type { Vault } from "@/stores/vaultStore";
import { EPOCH, parseRows, pruneTombstones, type RowClock, type SyncedRows } from "@/services/syncedRows";

export interface SyncedVault extends RowClock {
  name: string;
  teamId?: string;
}

export type VaultsSection = SyncedRows<SyncedVault>;

export function parseVaultsSection(value: unknown): VaultsSection {
  return parseRows(value, (r) =>
    typeof r.name === "string" && typeof r.updatedAt === "string"
      ? buildRow(r.name, r.updatedAt, r.teamId as string | undefined, r.deletedAt as string | undefined)
      : null);
}

function buildRow(name: string, updatedAt: string, teamId?: string, deletedAt?: string): SyncedVault {
  const row: SyncedVault = { name, updatedAt };
  if (teamId) row.teamId = teamId;
  if (deletedAt) row.deletedAt = deletedAt;
  return row;
}

export function vaultsSectionFrom(vaults: Vault[], deletedVaults: VaultsSection): VaultsSection {
  const section: VaultsSection = { ...deletedVaults };
  for (const vault of vaults) {
    // Older clients add a synced "personal" row as a second vault, so only a changed one travels.
    if (vault.id === "personal" && !vault.updatedAt) continue;
    section[vault.id] = buildRow(vault.teamId ? "" : vault.name, vault.updatedAt ?? EPOCH, vault.teamId);
  }
  return pruneTombstones(section);
}

export function vaultRowToVault(id: string, row: SyncedVault): Vault {
  const vault: Vault = { id, name: row.name, updatedAt: row.updatedAt };
  if (row.teamId) vault.teamId = row.teamId;
  return vault;
}
