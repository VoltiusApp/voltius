import { createSerialQueue } from "@/lib/serialQueue";
import type { NavItem } from "@/stores/uiStore";
import type { VaultClipboard, VaultClipboardKind } from "@/stores/vaultClipboardStore";
import { useHistoryStore } from "@/stores/historyStore";
import i18n from "@/i18n";
import { refuseWhilePreviewing } from "@/services/previewGuard";
import { missingSecretRights } from "@/services/permissions";
import { permissionsMissingError } from "@/services/permissionsMissing";
import { isSecretKind } from "@/services/teamVaultSecretKeys";

export interface ClipboardItem {
  id: string;
  kind: VaultClipboardKind;
}

export interface ClipboardAdapter {
  navItem: NavItem;
  /** False once an id has been deleted by a sync, another device, or the user. */
  exists: (id: string) => boolean;
  vaultIdOf: (id: string) => string;
  /** Destination folder, null at the vault root. */
  targetFolderId: () => string | null;
  /**
   * Destination vault, or null when the destination is the root — there is no
   * folder there to read a vault from, so every object keeps the vault it has and
   * no cross-vault authorization is needed.
   */
  targetVaultId: () => string | null;
  /**
   * Vaults the root listing currently shows. Only used to tell a root paste that
   * silently drops an object — its vault is not one of these — apart from the
   * ordinary no-op of pasting an object back where it already sits.
   */
  rootVaultIds?: () => string[];
  /** Current folder of an id, null when it sits at the root. */
  folderIdOf: (id: string) => string | null;
  /**
   * The objects nested anywhere under a folder. A folder paste writes its contents
   * too, so they need authorizing alongside EDIT_FOLDERS. Contents only — what the
   * subtree merely points at belongs in `danglingKinds`, which is not a permission
   * question and must not be demanded of the source vault.
   */
  folderContents: (folderId: string) => ClipboardItem[];
  /** Kinds the pasted set references but does not move, which would be left outside `destinationVaultId`. */
  danglingKinds?: (
    items: ClipboardItem[],
    folderIds: string[],
    destinationVaultId: string,
  ) => VaultClipboardKind[];
  /**
   * The referenced objects a paste would carry into `destinationVaultId` so that
   * nothing dangles — named for the confirmation, before anything is written.
   * Without it, what `danglingKinds` reports refuses the paste.
   */
  planCascade?: (
    items: ClipboardItem[],
    folderIds: string[],
    destinationVaultId: string,
    mode: "copy" | "cut",
  ) => CascadeEntry[];
  /**
   * Carries out `planCascade`, before the paste itself so the pasted objects can
   * point at whatever it created. Adapters record their own id remapping; the
   * paste does not thread one through.
   */
  applyCascade?: (
    items: ClipboardItem[],
    folderIds: string[],
    destinationVaultId: string,
    mode: "copy" | "cut",
  ) => Promise<void>;
  /**
   * False when the move is structurally impossible — reparenting a folder under
   * itself or under one of its own descendants. Consulted before moving so a
   * refused folder is not counted as moved.
   */
  canMoveFolder: (id: string, parentFolderId: string | null) => boolean;
  /**
   * `vaultId` is the vault the objects must end up in, or null to leave each one in
   * the vault it already has. It is passed explicitly rather than derived from
   * `folderId` so an undo can restore an object that came from a vault root, where
   * there is no folder to read the original vault back from.
   */
  moveItems: (ids: string[], folderId: string | null, vaultId: string | null) => Promise<void>;
  moveFolder: (id: string, parentFolderId: string | null, vaultId: string | null) => Promise<void>;
  /** Returns the ids of the created duplicates, in the same order. A null vault keeps each one's own. */
  duplicateItems: (ids: string[], folderId: string | null, vaultId: string | null) => Promise<string[]>;
  duplicateFolder: (id: string, parentFolderId: string | null, vaultId: string | null) => Promise<string>;
  /** Opens a paste: forgets what the previous one copied. */
  beginPaste?: () => void;
  /** Closes a write phase: points copies at objects copied after them in the same paste. */
  finishPaste?: () => Promise<void>;
  deleteItems: (ids: string[]) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  setSelection: (ids: string[]) => void;
  can: (permission: string, vaultId: string, objectId?: string) => boolean;
}

/**
 * One referenced object travelling with a paste. `move` empties the source of it;
 * `copy` leaves the original alone, which is what a shared object gets — a key
 * cannot serve two vaults at once, since its material is stored per vault, so the
 * only alternatives to a copy are breaking the objects left behind or rewriting
 * them, and neither belongs in a paste the user aimed somewhere else.
 */
export interface CascadeEntry {
  type: VaultClipboardKind;
  id: string;
  label: string;
  action: "move" | "copy";
  /** Vault the object sits in now — a `move` needs that vault to authorize losing it. */
  sourceVaultId: string;
}

export interface PasteResult {
  moved: number;
  created: number;
  skipped: number;
  blocked?: string[];
  /** A root paste left an object behind because it would have had to change vault. */
  crossVaultAtRoot?: boolean;
  /** Kinds the paste would have left referenced from outside the destination vault. */
  dangling?: VaultClipboardKind[];
}

const EMPTY: PasteResult = { moved: 0, created: 0, skipped: 0 };

const EDIT_PERMISSION: Record<string, string> = {
  connection: "EDIT_CONNECTIONS",
  port_forward: "EDIT_CONNECTIONS",
  identity: "EDIT_IDENTITIES",
  key: "EDIT_KEYS",
  snippet: "EDIT_SNIPPETS",
};

interface VaultMove {
  /** Every permission the object carries across the boundary. */
  permissions: string[];
  sourceVaultId: string;
  destinationVaultId: string | null;
  /** A move also deletes from the source, so the source must authorize too. */
  removesFromSource: boolean;
  objectId: string;
  /** Its secrets reach the destination too, moved or copied. */
  carriesSecrets: boolean;
}

const itemPermissions = (kind: string): string[] => [EDIT_PERMISSION[kind] ?? "EDIT_CONNECTIONS"];

// The folder's contents cross the vault boundary with it.
const folderPermissions = (adapter: ClipboardAdapter, id: string): string[] => [
  "EDIT_FOLDERS",
  ...new Set(adapter.folderContents(id).flatMap(({ kind }) => itemPermissions(kind))),
];

interface PastedObjects {
  items: { id: string; kind: string }[];
  folderIds: string[];
}

const itemMove = (
  { id, kind }: { id: string; kind: string },
  sourceVaultId: string,
  destinationVaultId: string | null,
  removesFromSource: boolean,
): VaultMove => ({
  permissions: itemPermissions(kind), sourceVaultId, destinationVaultId, removesFromSource, objectId: id, carriesSecrets: isSecretKind(kind),
});

/** A folder can hold objects of other vaults, so each one is checked against its own. */
function folderMoves(adapter: ClipboardAdapter, id: string, destination: string | null, removesFromSource: boolean): VaultMove[] {
  const ownVault = adapter.vaultIdOf(id);
  // Reparenting a folder within its vault leaves its contents alone; a copy puts them all in one vault.
  const contentsTo = removesFromSource ? (ownVault === destination ? null : destination) : destination ?? ownVault;
  return [
    {
      permissions: ["EDIT_FOLDERS"], sourceVaultId: ownVault, destinationVaultId: destination,
      removesFromSource, objectId: id, carriesSecrets: false,
    },
    ...adapter.folderContents(id).map((item) => itemMove(item, adapter.vaultIdOf(item.id), contentsTo, removesFromSource)),
  ];
}

const movesOf = (
  adapter: ClipboardAdapter,
  { items, folderIds }: PastedObjects,
  destinationOf: (id: string) => string | null,
  removesFromSource: boolean,
): VaultMove[] => [
  ...items.map((item) => itemMove(item, adapter.vaultIdOf(item.id), destinationOf(item.id), removesFromSource)),
  ...folderIds.flatMap((id) => folderMoves(adapter, id, destinationOf(id), removesFromSource)),
];

/**
 * A cross-vault move is two authorizations — a write on the destination and a
 * delete on the source — issued as separate calls. Both are checked here so a
 * permitted write cannot be followed by a refused delete, which would leave a
 * duplicate where the user asked for a move. The server remains the boundary;
 * this only stops a move that is already known to fail. Undo and redo are each a
 * cross-vault move of their own, with their own source and destination, so they
 * go through the same check before mutating anything.
 *
 * Both sides are checked against the same permission set, which is only sound
 * because `permissions` covers exactly what this paste writes and deletes —
 * merely-referenced kinds are `danglingKinds`, not permissions, and demanding
 * them of the source vault would refuse a move over objects it never touches.
 */
function blockedForMoves(adapter: ClipboardAdapter, moves: VaultMove[]): string[] {
  const blocked = new Set<string>();
  for (const move of moves) {
    const { sourceVaultId: source, destinationVaultId: destination } = move;
    // A null destination leaves every object in the vault it has.
    if (destination === null || source === destination) continue;
    if (move.carriesSecrets) {
      for (const permission of missingSecretRights(adapter.can, { id: move.objectId, vault_id: source })) blocked.add(permission);
    }
    for (const permission of move.permissions) {
      if (!adapter.can(permission, destination)) blocked.add(permission);
      if (move.removesFromSource && !adapter.can(permission, source, move.objectId)) {
        blocked.add(permission);
      }
    }
  }
  return [...blocked];
}

/** Permissions needed to delete objects from the vaults they currently sit in. */
function blockedForDeletes(
  adapter: ClipboardAdapter,
  targets: { id: string; permissions: string[] }[],
): string[] {
  const blocked = new Set<string>();
  for (const target of targets) {
    if (!adapter.exists(target.id)) continue;
    const vaultId = adapter.vaultIdOf(target.id);
    for (const permission of target.permissions) {
      if (!adapter.can(permission, vaultId, target.id)) blocked.add(permission);
    }
  }
  return [...blocked];
}

/**
 * Undo and redo have no result to report a refusal through, so a refused one
 * throws: historyStore restores the entry and raises its failure toast, leaving
 * the action retriable once the permission comes back.
 */
function refuse(blocked: string[]): void {
  if (blocked.length > 0) throw permissionsMissingError(blocked);
}

/**
 * One suppression window per store call rather than one around the whole paste.
 * The window is global — any `push` from anywhere is dropped while it is open —
 * so holding it open across an entire multi-object paste could swallow an
 * unrelated action's undo entry. Per-call windows shrink that to a single store
 * call. It does not close the hole: the only complete fix is an explicit
 * "don't record" argument threaded through all 35 push sites in the stores.
 */
const suppressed = <T>(fn: () => Promise<T>): Promise<T> =>
  useHistoryStore.getState().withoutHistory(fn);

/**
 * A root paste carries no destination vault, so every object keeps the one it has.
 * An object cut from a root of a vault the destination root does not even show is
 * therefore dropped: same folder (null), unreachable vault, nothing to do. That is
 * indistinguishable from a broken Ctrl+V, so it is reported.
 */
function strandsAtRoot(
  adapter: ClipboardAdapter,
  target: string | null,
  targetVault: string | null,
  ids: string[],
): boolean {
  // A destination vault is a destination even without a folder: the root of a
  // view scoped to one vault. Nothing is stranded there.
  if (target !== null || targetVault !== null) return false;
  const rootVaults = adapter.rootVaultIds?.() ?? [];
  if (rootVaults.length === 0) return false;
  return ids.some(
    (id) => adapter.folderIdOf(id) === null && !rootVaults.includes(adapter.vaultIdOf(id)),
  );
}

// Serializes pastes so a second one queues behind an in-flight one instead of
// racing it. Module-level, shared by every caller — the pages and the headless
// api.objects alike: `pasteFromClipboard` registers its undo entry inside a
// `withoutHistory` window, which is a depth counter, so an overlapping paste
// holds that window open and the other one's history entry is silently dropped.
export const runPaste = createSerialQueue();

export async function pasteFromClipboard(
  clipboard: VaultClipboard,
  adapter: ClipboardAdapter,
): Promise<PasteResult> {
  if (!clipboard || clipboard.tab !== adapter.navItem || refuseWhilePreviewing()) return EMPTY;

  const target = adapter.targetFolderId();
  const targetVault = adapter.targetVaultId();
  const liveItems = clipboard.items.filter((i) => adapter.exists(i.id));
  const liveFolders = clipboard.folderIds.filter((id) => adapter.exists(id));
  const skipped =
    clipboard.items.length - liveItems.length + (clipboard.folderIds.length - liveFolders.length);

  if (liveItems.length === 0 && liveFolders.length === 0) {
    return { ...EMPTY, skipped };
  }
  adapter.beginPaste?.();

  // The cascade writes objects of its own into the destination, so its kinds are
  // authorized alongside the paste's. Checked here rather than inside the cascade
  // so an unauthorized paste refuses whole instead of half-completing.
  const cascade =
    targetVault === null
      ? []
      : adapter.planCascade?.(liveItems, liveFolders, targetVault, clipboard.mode) ?? [];
  const cascadeMoves = cascade.map((entry) =>
    itemMove({ id: entry.id, kind: entry.type }, entry.sourceVaultId, targetVault, entry.action === "move"));
  const pasteMoves = () =>
    movesOf(adapter, { items: liveItems, folderIds: liveFolders }, () => targetVault, clipboard.mode === "cut");

  const blocked = blockedForMoves(adapter, [
    ...pasteMoves(),
    ...cascadeMoves,
  ]);
  if (blocked.length > 0) return { ...EMPTY, skipped, blocked };

  // Checked after permissions so an unauthorized paste reports the permission,
  // which is the more actionable of the two.
  const dangling =
    targetVault === null
      ? []
      : adapter.danglingKinds?.(liveItems, liveFolders, targetVault) ?? [];
  if (dangling.length > 0) {
    // Resolved rather than refused where the adapter can carry the references
    // along. Before any of the paste's own writes, so the objects it creates can
    // already point at what the cascade produced.
    if (!adapter.applyCascade) return { ...EMPTY, skipped, dangling };
    await adapter.applyCascade(liveItems, liveFolders, targetVault!, clipboard.mode);
  }

  if (clipboard.mode === "cut") {
    const crossVaultAtRoot = strandsAtRoot(adapter, target, targetVault, [
      ...liveItems.map((i) => i.id),
      ...liveFolders,
    ]);
    // Skipped only when the object is ALREADY where the paste would put it. The
    // folder alone does not say that: two vault roots are both `null`, so
    // comparing folders only made a cut between them look like a no-op.
    const inPlace = (id: string) =>
      adapter.folderIdOf(id) === target
      && (targetVault === null || adapter.vaultIdOf(id) === targetVault);
    const itemIds = liveItems.map((i) => i.id).filter((id) => !inPlace(id));
    const folderIds = liveFolders.filter(
      (id) => !inPlace(id) && adapter.canMoveFolder(id, target),
    );
    // The origin vault is recorded alongside the origin folder: an object cut from
    // a vault root has no origin folder to read its vault back from at undo time.
    const origins = new Map<string, { folderId: string | null; vaultId: string }>();
    for (const id of [...itemIds, ...folderIds]) {
      origins.set(id, { folderId: adapter.folderIdOf(id), vaultId: adapter.vaultIdOf(id) });
    }
    const originOf = (id: string) => origins.get(id) ?? { folderId: null, vaultId: null };
    const movedItems = liveItems.filter((i) => itemIds.includes(i.id));
    // Read at undo/redo time, not paste time: the source is wherever the object
    // sits now, and the permission may have been revoked since.
    const movesTo = (destinationOf: (id: string) => string | null) =>
      movesOf(adapter, { items: movedItems, folderIds }, destinationOf, true);

    // Suppressed: each store method records its own entry, and undoing those
    // stale entries after the composite undo has already run throws on team
    // vaults, which wedges the history stack.
    if (itemIds.length > 0) {
      await suppressed(() => adapter.moveItems(itemIds, target, targetVault));
    }
    for (const id of folderIds) {
      await suppressed(() => adapter.moveFolder(id, target, targetVault));
    }
    await adapter.finishPaste?.();
    const moved = itemIds.length + folderIds.length;
    if (moved === 0) return { moved: 0, created: 0, skipped, crossVaultAtRoot };
    adapter.setSelection([...itemIds, ...folderIds]);

    useHistoryStore.getState().push({
      label: i18n.t("common.history.movedItems", { count: moved }),
      undo: async () => {
        refuse(blockedForMoves(adapter, movesTo((id) => originOf(id).vaultId)));
        // One call per origin: moveItems takes a single destination folder+vault.
        for (const id of itemIds) {
          const origin = originOf(id);
          await adapter.moveItems([id], origin.folderId, origin.vaultId);
        }
        for (const id of folderIds) {
          const origin = originOf(id);
          await adapter.moveFolder(id, origin.folderId, origin.vaultId);
        }
      },
      redo: async () => {
        refuse(blockedForMoves(adapter, movesTo(() => targetVault)));
        if (itemIds.length > 0) await adapter.moveItems(itemIds, target, targetVault);
        for (const id of folderIds) await adapter.moveFolder(id, target, targetVault);
      },
    });
    return { moved, created: 0, skipped, crossVaultAtRoot };
  }

  // See the cut branch: the per-object entries the stores push are suppressed so
  // this paste owns exactly one history entry, one store call at a time.
  const duplicateAll = async () => {
    const items =
      liveItems.length > 0
        ? await suppressed(() => adapter.duplicateItems(liveItems.map((i) => i.id), target, targetVault))
        : [];
    const folders: string[] = [];
    for (const id of liveFolders) {
      folders.push(await suppressed(() => adapter.duplicateFolder(id, target, targetVault)));
    }
    await adapter.finishPaste?.();
    return { items, folders };
  };

  let { items: createdItemIds, folders: createdFolderIds } = await duplicateAll();

  const created = createdItemIds.length + createdFolderIds.length;
  if (created === 0) return { moved: 0, created: 0, skipped };
  adapter.setSelection([...createdItemIds, ...createdFolderIds]);

  useHistoryStore.getState().push({
    label: i18n.t("common.history.pastedItems", { count: created }),
    undo: async () => {
      refuse(
        blockedForDeletes(adapter, [
          ...createdItemIds.map((id, i) => ({
            id,
            permissions: itemPermissions(liveItems[i]?.kind ?? "connection"),
          })),
          ...createdFolderIds.map((id) => ({ id, permissions: folderPermissions(adapter, id) })),
        ]),
      );
      if (createdItemIds.length > 0) await adapter.deleteItems(createdItemIds);
      for (const id of createdFolderIds) await adapter.deleteFolder(id);
    },
    // Redo re-creates under fresh ids, so the holders must be refreshed for the
    // next undo to delete the right objects.
    redo: async () => {
      refuse(blockedForMoves(adapter, pasteMoves()));
      adapter.beginPaste?.();
      const again = await duplicateAll();
      createdItemIds = again.items;
      createdFolderIds = again.folders;
    },
  });
  return { moved: 0, created, skipped };
}
