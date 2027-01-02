import type { PluginAPI, PluginFolder, PluginFolderKind, PluginObjectPlacement } from "../api";
import { FOLDER } from "../objectTables";
import { vaultOf } from "./vaultOf";

interface FolderRecord {
  id: string;
  name: string;
  object_type: string;
  vault_id?: string;
  parent_folder_id?: string;
  color?: string;
  icon?: string;
  pinned?: boolean;
}

export type FolderWrite = Omit<FolderRecord, "id">;

export interface FolderPorts {
  /** Snippet folders are loaded by their own page, so a cold app has none. */
  hydrate(): Promise<void>;
  /** connection, keychain and port_forwarding folders. */
  general: {
    list(): FolderRecord[];
    save(data: FolderWrite): Promise<FolderRecord>;
    update(id: string, data: FolderWrite): Promise<void>;
    remove(id: string, cascade: boolean): Promise<void>;
  };
  /** Snippet folders live in their own store, and its delete takes no cascade flag. */
  snippet: {
    list(): FolderRecord[];
    save(data: FolderWrite): Promise<FolderRecord>;
    update(id: string, data: FolderWrite): Promise<void>;
    remove(id: string): Promise<void>;
  };
  isTeamVault(id: string): boolean;
  /** False for a vault id nothing resolves — a folder written into one is invisible. */
  vaultExists(id: string): boolean;
}

export const FOLDER_KINDS: PluginFolderKind[] = [
  "connection",
  "keychain",
  "port_forwarding",
  "snippet",
];

const assertKind = (kind: string): PluginFolderKind => {
  if (!(FOLDER_KINDS as string[]).includes(kind)) {
    throw new Error(`Unknown folder kind "${kind}". Use one of: ${FOLDER_KINDS.join(", ")}`);
  }
  return kind as PluginFolderKind;
};

/** What a store write takes; empty leaves the app's own default. */
export interface Placement {
  vault_id?: string;
  folder_id?: string;
}

const allFolders = (ports: FolderPorts): FolderRecord[] => [...ports.general.list(), ...ports.snippet.list()];

/** An object filed where no page lists it exists but can't be reached, so each such place is refused. */
function checkedPlacement(ports: FolderPorts, kind: PluginFolderKind, input: PluginObjectPlacement): Placement {
  if (input.vault_id == null && input.folder_id == null) return {};
  const folder = input.folder_id == null ? undefined : allFolders(ports).find((f) => f.id === input.folder_id);
  if (input.folder_id != null && !folder) throw new Error(`Folder "${input.folder_id}" not found`);
  if (folder && folder.object_type !== kind) {
    throw new Error(`Folder "${folder.id}" is of kind ${folder.object_type}, not ${kind}`);
  }
  const vaultId = input.vault_id ?? (folder ? vaultOf(folder) : "personal");
  if (!ports.vaultExists(vaultId)) throw new Error(`Vault "${vaultId}" not found`);
  if (ports.isTeamVault(vaultId)) throw new Error(`Vault "${vaultId}" is a team vault and cannot be written from here`);
  if (folder && vaultOf(folder) !== vaultId) {
    throw new Error(`Folder "${folder.id}" is in vault "${vaultOf(folder)}", not "${vaultId}"`);
  }
  return { vault_id: vaultId, folder_id: folder?.id };
}

/** Where each new object goes. A folder given alone brings its vault. */
export async function placeNew(
  ports: FolderPorts, kind: PluginFolderKind, inputs: PluginObjectPlacement[],
): Promise<Placement[]> {
  if (inputs.some((input) => input.folder_id != null)) await ports.hydrate();
  return inputs.map((input) => checkedPlacement(ports, kind, input));
}

/** An update may also file a saved object elsewhere; its folder must then be in its vault. */
export async function checkRefiled(
  place: (input: PluginObjectPlacement) => Promise<Placement>, before: PluginObjectPlacement, after: PluginObjectPlacement,
): Promise<void> {
  const moved = vaultOf(after) !== vaultOf(before) || (after.folder_id ?? null) !== (before.folder_id ?? null);
  if (moved) await place(after);
}

export function createFoldersAPI(ports: FolderPorts) {
  const project = (f: FolderRecord): PluginFolder => ({
    ...FOLDER.read(f),
    id: f.id,
    name: f.name,
    kind: f.object_type as PluginFolderKind,
    vaultId: f.vault_id ?? "personal",
    parentFolderId: f.parent_folder_id ?? null,
    team: ports.isTeamVault(f.vault_id ?? "personal"),
  });

  const all = () => allFolders(ports);

  const findRecord = (id: string): FolderRecord => {
    const found = all().find((f) => f.id === id);
    if (!found) throw new Error(`Folder "${id}" not found`);
    return found;
  };

  const refuseTeam = (vaultId: string, verb: string): void => {
    if (ports.isTeamVault(vaultId)) {
      throw new Error(`Folder is in team vault "${vaultId}" and cannot be ${verb} from here`);
    }
  };

  const requireName = (name: string): string => {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("A folder name cannot be empty");
    return trimmed;
  };

  /** The store replaces the record, so everything not patched is carried over. */
  const update = async (
    id: string,
    patch: Parameters<PluginAPI["folders"]["update"]>[1],
  ): Promise<void> => {
    const record = findRecord(id);
    refuseTeam(record.vault_id ?? "personal", "changed");
    const data: FolderWrite = {
      ...FOLDER.merge(record, patch),
      ...(patch.name === undefined ? {} : { name: requireName(patch.name) }),
    };
    if (record.object_type === "snippet") await ports.snippet.update(id, data);
    else await ports.general.update(id, data);
  };

  return {
    list: (kind?: PluginFolderKind): PluginFolder[] => {
      if (kind === undefined) return all().map(project);
      const validated = assertKind(kind);
      const source = validated === "snippet" ? ports.snippet.list() : ports.general.list();
      return source.filter((f) => f.object_type === validated).map(project);
    },

    create: async (input: {
      kind: PluginFolderKind;
      name: string;
      vaultId?: string;
      parentFolderId?: string;
    }): Promise<PluginFolder> => {
      const kind = assertKind(input.kind);
      const [place] = await placeNew(ports, kind, [{ vault_id: input.vaultId, folder_id: input.parentFolderId }]);
      const data: FolderWrite = {
        name: requireName(input.name),
        object_type: kind,
        vault_id: place.vault_id ?? "personal",
        parent_folder_id: place.folder_id,
      };
      const store = kind === "snippet" ? ports.snippet : ports.general;
      return project(await store.save(data));
    },

    update,

    /** Name only: kind, vault and parent are carried over so a rename cannot reparent. */
    rename: (id: string, name: string): Promise<void> => update(id, { name }),

    delete: async (id: string, opts?: { cascade?: boolean }): Promise<void> => {
      const record = findRecord(id);
      refuseTeam(record.vault_id ?? "personal", "deleted");
      if (record.object_type === "snippet") {
        // Refused rather than ignored: the snippet store always cascades, and
        // silently accepting cascade:false would promise contents survive.
        if (opts?.cascade === false) {
          throw new Error("A snippet folder always deletes its contents; cascade cannot be disabled");
        }
        await ports.snippet.remove(id);
        return;
      }
      await ports.general.remove(id, opts?.cascade !== false);
    },
  };
}

export type FoldersAPI = ReturnType<typeof createFoldersAPI>;
