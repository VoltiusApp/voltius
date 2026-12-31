import { create } from "zustand";
import { assertNotPreviewing } from "@/services/previewGuard";
import type { Connection, ConnectionFormData, NetbirdSettings } from "@/types";
import { migrateLegacyNetbird } from "@/services/netbirdSettings";
import * as api from "@/services/connections";
import { syncAfterEdit } from "@/stores/syncAfterEdit";
import { useHistoryStore } from "@/stores/historyStore";
import i18n from "@/i18n";
import { pushCreateHistory, pushDeleteHistory, pushUpdateHistory, pushTeamDeleteHistory, historyLabel } from "@/stores/recreateHistory";
import { isTeamVaultId, findTeamEntry, setTeamMapEntry, clearTeamMapEntry, upsertInTeamMap, removeFromTeamMap, applyVaultTransition, saveStampedTeamObject } from "@/stores/teamVaultMap";
import { reportAuditMutation } from "@/services/auditMutations";
import { removeTeamVaultObject, saveTeamVaultObject } from "@/services/teamObjectPersistence";
import { rulesSourceOf } from "@/services/ruleSetIntent";
import { classifyVaultTransition, migrateVaultObject } from "@/services/teamVaultMigration";
import { withPin } from "@/stores/withPin";
import { retagPersonal } from "@/stores/retagPersonal";
import { managedOwnedOf } from "@/stores/sshConfigStore";
import { keepOwned } from "@/services/sshConfig/hostFields";
import { useTeamObjectPrefsStore } from "@/stores/teamObjectPrefsStore";
import { assertLoginsStayPut } from "@/services/identityGuard";
import { useHostMuxStore } from "@/stores/hostMuxStore";
import { newerConnectionFields } from "@/utils/newerConnectionFields";

/** "linux" is detection's fallback for an unrecognised OS, so it never replaces a saved distro. */
export function detectionChangesDistro(saved: string | undefined, detected: string): boolean {
  return saved !== detected && !(saved && detected === "linux");
}

/** A user-picked icon. One equal to the distro was copied from it (older builds did), so it follows the distro. */
export function iconIsOverride(c: Pick<Connection, "icon" | "distro">): boolean {
  return !!c.icon && c.icon !== c.distro;
}

/**
 * Canonical Connection → ConnectionFormData mapper. Exhaustive against every
 * field of ConnectionFormData so a full edit payload can be rebuilt from an
 * existing record without silently dropping fields. `connection_update` is a
 * near-total replace (see merge_form_into_connection), so any field omitted
 * from an update payload is wiped — always build partial updates by spreading
 * this, e.g. `{ ...connectionToFormData(c), ping_disabled: !c.ping_disabled }`.
 */
export function connectionToFormData(c: Connection): ConnectionFormData {
  return {
    name: c.name, host: c.host, port: c.port, username: c.username,
    auth_type: c.auth_type, tags: c.tags, identity_id: c.identity_id, key_id: c.key_id,
    folder_id: c.folder_id, vault_id: c.vault_id, jump_hosts: c.jump_hosts, env_vars: c.env_vars,
    ssh_agent: c.ssh_agent, agent_forwarding: c.agent_forwarding, legacy_algorithms: c.legacy_algorithms, pre_command: c.pre_command, post_command: c.post_command,
    pre_snippet_id: c.pre_snippet_id, post_snippet_id: c.post_snippet_id, pre_command_mode: c.pre_command_mode, ask_vars_each_time: c.ask_vars_each_time,
    login_scripts: c.login_scripts, login_steps: c.login_steps,
    terminal_encoding: c.terminal_encoding, distro: c.distro, icon: c.icon, pinned: c.pinned,
    ping_disabled: c.ping_disabled, share_connection: c.share_connection, shell_integration: c.shell_integration,
    keepalive_preset: c.keepalive_preset, auth_timeout_secs: c.auth_timeout_secs, detected_ports: c.detected_ports, forward_ports: c.forward_ports, persist_session: c.persist_session, proxy: c.proxy,
    connection_type: c.connection_type, serial_port: c.serial_port, serial_baud: c.serial_baud,
    serial_data_bits: c.serial_data_bits, serial_parity: c.serial_parity, serial_stop_bits: c.serial_stop_bits,
    serial_flow_control: c.serial_flow_control, serial_auto_reconnect: c.serial_auto_reconnect, telnet_local_echo: c.telnet_local_echo, ftp_secure: c.ftp_secure, web_secure: c.web_secure,
    webdav_url: c.webdav_url,
    database: c.database,
    vnc: c.vnc,
    rdp: c.rdp,
    rdp_gateway: c.rdp_gateway,
    local: c.local,
    notes: c.notes,
    port_knock: c.port_knock,
    netbird: c.netbird,
    wake_on_lan: c.wake_on_lan,
  };
}

// Only the listed `?? prev?.x` fields and record bookkeeping fall back to
// `prev`; every other field comes from `data` alone, so an omitted key stays absent.
export function connectionFromForm(
  data: ConnectionFormData,
  base: { id: string; now: string; prev?: Connection; pinned?: boolean },
): Connection {
  const { id, now, prev } = base;
  return {
    ...newerConnectionFields(prev),
    ...data,
    id,
    name: data.name,
    host: data.host ?? prev?.host ?? "",
    port: data.port ?? prev?.port ?? 0,
    username: data.username ?? prev?.username ?? "",
    auth_type: data.auth_type ?? prev?.auth_type ?? "password",
    tags: data.tags ?? prev?.tags ?? [],
    vault_id: data.vault_id ?? prev?.vault_id ?? "personal",
    distro: data.distro ?? prev?.distro,
    icon: data.icon === "" ? undefined : (data.icon ?? prev?.icon),
    pinned: base.pinned ?? data.pinned,
    connection_type: data.connection_type ?? prev?.connection_type,
    serial_port: data.serial_port ?? prev?.serial_port,
    serial_baud: data.serial_baud ?? prev?.serial_baud,
    serial_data_bits: data.serial_data_bits ?? prev?.serial_data_bits,
    serial_parity: data.serial_parity ?? prev?.serial_parity,
    serial_stop_bits: data.serial_stop_bits ?? prev?.serial_stop_bits,
    serial_flow_control: data.serial_flow_control ?? prev?.serial_flow_control,
    serial_auto_reconnect: data.serial_auto_reconnect ?? prev?.serial_auto_reconnect,
    ftp_secure: data.ftp_secure ?? prev?.ftp_secure,
    web_secure: data.web_secure ?? prev?.web_secure,
    webdav_url: data.webdav_url ?? prev?.webdav_url,
    database: data.database ?? prev?.database,
    created_at: prev?.created_at ?? now,
    last_used_at: prev?.last_used_at ?? null,
    deleted_at: prev?.deleted_at,
    sort_key: prev?.sort_key,
    updated_at: now,
    clocks: prev ? { ...prev.clocks, updated_at: now } : { created_at: now, updated_at: now },
  };
}

// ─── Store ────────────────────────────────────────────────────────────────────

export const patchConnection = (c: Connection, patch: Partial<ConnectionFormData>) =>
  useConnectionStore.getState().updateConnection(c.id, { ...connectionToFormData(c), ...patch });

const saveMigratedNetbird = (c: Connection, netbird: NetbirdSettings) => patchConnection(c, { netbird });

interface ConnectionStore {
  connections: Connection[];
  loading: boolean;
  teamConnections: Record<string, Connection[]>;
  loadConnections: () => Promise<void>;
  setTeamConnections: (teamId: string, items: Connection[]) => void;
  clearTeamConnections: (teamId?: string) => void;
  saveConnection: (data: ConnectionFormData) => Promise<Connection>;
  updateConnection: (id: string, data: ConnectionFormData) => Promise<void>;
  deleteConnection: (id: string) => Promise<void>;
  setDistro: (id: string, distro: string, opts?: { detected?: boolean }) => Promise<void>;
  setLastUsed: (id: string) => Promise<void>;
  renameTag: (oldName: string, newName: string) => Promise<void>;
  deleteTag: (name: string) => Promise<void>;
  pinConnection: (id: string, pinned: boolean | null) => Promise<void>;
  pinConnectionForTeam: (id: string, pinned: boolean) => Promise<void>;
}

export const useConnectionStore = create<ConnectionStore>((set, get) => ({
  connections: [],
  loading: false,
  teamConnections: {},

  loadConnections: async () => {
    set({ loading: true });
    const connections = await api.listConnections();
    set({ connections, loading: false });
    void migrateLegacyNetbird(connections, saveMigratedNetbird);
  },

  setTeamConnections: (teamId, items) => {
    set((s) => ({ teamConnections: setTeamMapEntry(s.teamConnections, teamId, items) }));
    void migrateLegacyNetbird(items, saveMigratedNetbird);
  },

  clearTeamConnections: (teamId) =>
    set((s) => ({ teamConnections: clearTeamMapEntry(s.teamConnections, teamId) })),

  saveConnection: async (data) => {
    assertNotPreviewing();
    await assertLoginsStayPut(undefined, data);
    if (isTeamVaultId(data.vault_id)) {
      const now = new Date().toISOString();
      const conn = connectionFromForm(data, { id: crypto.randomUUID(), now });
      const vaultId = data.vault_id!;
      await saveTeamVaultObject(vaultId, "connection", conn, { rulesFrom: rulesSourceOf(data) });
      set((s) => ({ teamConnections: upsertInTeamMap(s.teamConnections, vaultId, conn) }));
      reportAuditMutation("connection", "created", { id: conn.id, name: conn.name ?? conn.host, vault_id: conn.vault_id });
      pushCreateHistory({
        label: historyLabel("connection", "Created", data.name ?? data.host),
        id: conn.id,
        data,
        create: (d) => useConnectionStore.getState().saveConnection(d),
        remove: (cid) => useConnectionStore.getState().deleteConnection(cid),
      });
      return conn;
    }

    const conn = await api.saveConnection(data);
    const connections = await api.listConnections();
    set({ connections });
    syncAfterEdit("connection");
    reportAuditMutation("connection", "created", { id: conn.id, name: conn.name ?? conn.host, vault_id: conn.vault_id });
    pushCreateHistory({
      label: historyLabel("connection", "Created", data.name ?? data.host),
      id: conn.id,
      data,
      create: (d) => useConnectionStore.getState().saveConnection(d),
      remove: (cid) => useConnectionStore.getState().deleteConnection(cid),
    });
    return conn;
  },

  updateConnection: async (id, input) => {
    assertNotPreviewing();
    const existing = findAnyConnection(id);
    const data = existing ? keepOwned(existing, input, managedOwnedOf(id)) : input;
    await assertLoginsStayPut(existing, existing ? connectionFromForm(data, { id, now: existing.updated_at, prev: existing }) : data);
    const teamEntry = findTeamEntry(get().teamConnections, id);
    if (teamEntry) {
      const now = new Date().toISOString();
      const prev = teamEntry.item;
      const payload = withPin(data, prev);
      const updated = connectionFromForm(data, { id, now, prev, pinned: payload.pinned });
      const { teamId } = teamEntry;
      const migrated = await migrateVaultObject({
        previousVaultId: teamId,
        nextVaultId: updated.vault_id,
        isTeamVaultId,
        item: updated,
        updateLocal: () => api.updateConnection(id, payload),
        adoptLocal: () => api.adoptConnection(id, payload),
        saveTeam: (teamId, item) => saveTeamVaultObject(teamId, "connection", item),
        removeTeam: removeTeamVaultObject,
      });
      const transition = classifyVaultTransition(teamId, migrated.vault_id, isTeamVaultId);
      const connections = transition.kind === "team-to-local" ? await api.listConnections() : undefined;
      set((s) => {
        const next = applyVaultTransition(s.teamConnections, transition, id, migrated, teamId);
        return connections ? { connections, teamConnections: next } : { teamConnections: next };
      });
      reportAuditMutation("connection", "updated", { id: updated.id, name: updated.name ?? updated.host, vault_id: updated.vault_id });
      recordConnectionUpdate(prev, data);
      return;
    }

    const prev = get().connections.find((c) => c.id === id);
    const payload = prev ? withPin(data, prev) : data;
    const now = new Date().toISOString();
    const item: Connection = prev
      ? connectionFromForm(data, { id, now, prev, pinned: payload.pinned })
      : ({ id, vault_id: data.vault_id } as Connection);
    const updated = await migrateVaultObject({
      previousVaultId: prev?.vault_id,
      nextVaultId: data.vault_id ?? prev?.vault_id,
      isTeamVaultId,
      item,
      updateLocal: () => api.updateConnection(id, payload),
      adoptLocal: () => api.adoptConnection(id, payload),
      saveTeam: (teamId, item) => saveTeamVaultObject(teamId, "connection", item),
      removeTeam: removeTeamVaultObject,
    });
    const connections = await api.listConnections();
    const transition = classifyVaultTransition(prev?.vault_id, updated.vault_id, isTeamVaultId);
    // A same-scope move can still land in a team vault: an object already filed
    // in one but tracked in the local list re-saves there rather than nowhere.
    const stayTeamId = isTeamVaultId(updated.vault_id) ? updated.vault_id : undefined;
    set((s) => ({
      connections,
      teamConnections: applyVaultTransition(s.teamConnections, transition, id, updated, stayTeamId),
    }));
    syncAfterEdit("connection", id);
    if (prev) reportAuditMutation("connection", "updated", { id, name: data.name ?? prev.name ?? prev.host, vault_id: data.vault_id ?? prev.vault_id });
    if (prev) recordConnectionUpdate(prev, data);
  },

  deleteConnection: async (id) => {
    assertNotPreviewing();
    useHostMuxStore.getState().forget(id);
    const teamEntry = findTeamEntry(get().teamConnections, id);
    if (teamEntry) {
      const { teamId, item: prev } = teamEntry;
      await removeTeamVaultObject(teamId, id);
      set((s) => ({ teamConnections: removeFromTeamMap(s.teamConnections, teamId, id) }));
      reportAuditMutation("connection", "deleted", { id: prev.id, name: prev.name ?? prev.host, vault_id: prev.vault_id });
      pushTeamDeleteHistory({
        label: historyLabel("connection", "Deleted", prev.name ?? prev.host),
        teamId,
        type: "connection",
        item: prev,
        putBack: (c) => {
          set((s) => ({ teamConnections: upsertInTeamMap(s.teamConnections, teamId, c) }));
          reportAuditMutation("connection", "created", { id: c.id, name: c.name ?? c.host, vault_id: c.vault_id });
        },
        remove: (cid) => useConnectionStore.getState().deleteConnection(cid),
      });
      return;
    }

    const prev = get().connections.find((c) => c.id === id);
    await api.deleteConnection(id);
    const connections = await api.listConnections();
    set({ connections });
    syncAfterEdit("connection", id);
    if (prev) reportAuditMutation("connection", "deleted", { id: prev.id, name: prev.name ?? prev.host, vault_id: prev.vault_id });
    if (prev) {
      const prevData: ConnectionFormData = connectionToFormData(prev);
      pushDeleteHistory({
        label: historyLabel("connection", "Deleted", prev.name ?? prev.host),
        id,
        data: prevData,
        create: (d) => useConnectionStore.getState().saveConnection(d),
        remove: (cid) => useConnectionStore.getState().deleteConnection(cid),
      });
    }
  },

  setDistro: async (id, distro, opts) => {
    const teamEntry = findTeamEntry(get().teamConnections, id);
    const prev = teamEntry?.item ?? get().connections.find((c) => c.id === id);
    if (opts?.detected && !detectionChangesDistro(prev?.distro, distro)) return;
    const clearIcon = !!prev?.icon && !iconIsOverride(prev);
    const patch: Partial<Connection> = clearIcon ? { distro, icon: undefined } : { distro };
    if (teamEntry) {
      const updated = await saveStampedTeamObject(teamEntry.teamId, "connection", teamEntry.item, patch);
      set((s) => ({ teamConnections: upsertInTeamMap(s.teamConnections, teamEntry.teamId, updated) }));
    } else {
      await api.setConnectionDistro(id, distro, clearIcon);
      set((s) => ({
        connections: s.connections.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      }));
      syncAfterEdit("connection", id);
    }
    if (prev) {
      const prevDistro = prev.distro ?? "";
      useHistoryStore.getState().push({
        label: i18n.t("common.history.distroChanged", { name: prev.name ?? prev.host }),
        undo: async () => { await useConnectionStore.getState().setDistro(id, prevDistro); },
        redo: async () => { await useConnectionStore.getState().setDistro(id, distro); },
      });
    }
  },

  setLastUsed: async (id) => {
    const now = new Date().toISOString();
    const teamEntry = findTeamEntry(get().teamConnections, id);
    if (teamEntry) {
      const { teamId, item: prev } = teamEntry;
      const updated: Connection = { ...prev, last_used_at: now };
      await saveTeamVaultObject(teamId, "connection", updated);
      set((s) => ({ teamConnections: upsertInTeamMap(s.teamConnections, teamId, updated) }));
      return;
    }

    await api.setConnectionLastUsed(id);
    set((s) => ({
      connections: s.connections.map((c) =>
        c.id === id ? { ...c, last_used_at: now } : c,
      ),
    }));
    syncAfterEdit("connection", id);
  },

  renameTag: async (oldName, newName) => {
    assertNotPreviewing();
    await retagConnections(oldName, (tags) => tags.map((t) => (t === oldName ? newName : t)));

    useHistoryStore.getState().push({
      label: i18n.t("common.history.tagRenamed", { from: oldName, to: newName }),
      undo: async () => { await useConnectionStore.getState().renameTag(newName, oldName); },
      redo: async () => { await useConnectionStore.getState().renameTag(oldName, newName); },
    });
  },

  deleteTag: async (name) => {
    assertNotPreviewing();
    const retagged = await retagConnections(name, (tags) => tags.filter((t) => t !== name));
    const prevTagsById = new Map(retagged.map((c) => [c.id, c.tags]));

    useHistoryStore.getState().push({
      label: i18n.t("common.history.tagDeleted", { name }),
      undo: async () => {
        const store = useConnectionStore.getState();
        await Promise.all(
          [...prevTagsById.entries()].map(([connId, tags]) => {
            const conn = store.connections.find((c) => c.id === connId);
            if (!conn) return Promise.resolve();
            return store.updateConnection(connId, { ...connectionToFormData(conn), tags });
          }),
        );
      },
      redo: async () => { await useConnectionStore.getState().deleteTag(name); },
    });
  },

  pinConnection: async (id, pinned) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamConnections, id);
    if (teamEntry) {
      await useTeamObjectPrefsStore.getState().setPinned(teamEntry.teamId, id, pinned);
      return;
    }

    const conn = get().connections.find((c) => c.id === id);
    if (!conn) return;
    const nextPinned = pinned ?? false;
    await api.updateConnection(id, { ...connectionToFormData(conn), pinned: nextPinned });
    set((s) => ({ connections: s.connections.map((c) => c.id === id ? { ...c, pinned: nextPinned } : c) }));
    syncAfterEdit("connection", id);
  },

  pinConnectionForTeam: async (id, pinned) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamConnections, id);
    if (!teamEntry) return;
    const { teamId } = teamEntry;
    const updated = await saveStampedTeamObject(teamId, "connection", teamEntry.item, { pinned });
    set((s) => ({ teamConnections: upsertInTeamMap(s.teamConnections, teamId, updated) }));
  },
}));

/** Personal and in-memory team connections — the non-React counterpart of `useAllConnections`. */
export function allConnections(): Connection[] {
  const { connections, teamConnections } = useConnectionStore.getState();
  return [...connections, ...Object.values(teamConnections).flat()];
}

export function findAnyConnection(id: string): Connection | undefined {
  return allConnections().find((c) => c.id === id);
}

// Returns the personal connections as they were before the rewrite.
async function retagConnections(tag: string, rewrite: (tags: string[]) => string[]): Promise<Connection[]> {
  const personal = await retagPersonal(useConnectionStore.getState().connections, connectionToFormData, api.updateConnection, tag, rewrite);
  useConnectionStore.setState({ connections: await api.listConnections() });
  syncAfterEdit("connection");

  const team = Object.entries(useConnectionStore.getState().teamConnections).flatMap(([teamId, conns]) =>
    conns.filter((c) => c.tags.includes(tag)).map((c) => ({ teamId, id: c.id })),
  );
  await Promise.all(team.map(({ teamId, id }) => retagTeamConnection(teamId, id, tag, rewrite)));
  return personal;
}

async function retagTeamConnection(
  teamId: string,
  id: string,
  tag: string,
  rewrite: (tags: string[]) => string[],
): Promise<void> {
  const current = () => useConnectionStore.getState().teamConnections[teamId]?.find((c) => c.id === id);
  for (let c = current(); c?.tags.includes(tag); c = current()) {
    const updated = await saveStampedTeamObject(teamId, "connection", c, { tags: rewrite(c.tags) });
    const now = current();
    if (!now) return;
    // Edited while the save was in flight: retag that copy rather than revert it.
    if (now.updated_at !== c.updated_at) continue;
    useConnectionStore.setState((s) => ({ teamConnections: upsertInTeamMap(s.teamConnections, teamId, updated) }));
    return;
  }
}

function recordConnectionUpdate(prev: Connection, data: ConnectionFormData): void {
  pushUpdateHistory({
    label: historyLabel("connection", "Updated", prev.name ?? prev.host),
    kind: "connection",
    id: prev.id,
    before: connectionToFormData(prev),
    after: data,
    update: (id, d) => useConnectionStore.getState().updateConnection(id, d),
  });
}
