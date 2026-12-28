import type { TFunction } from "i18next";
import type { Folder } from "@/types";

interface FolderDeleteMessagesInput {
  t: TFunction;
  /** i18n namespace of the page, e.g. `hosts.page`. */
  prefix: string;
  /** The folders the page can see, to tell a folder id from an item id. */
  folders: Folder[];
  /** Ids of every item nested anywhere under `folderId`. */
  itemIdsInFolderTree: (folderId: string) => string[];
  /** A sentence to add for the items that would go, if there is something to say about them. */
  noteFor?: (itemIds: string[]) => string | null;
}

/**
 * The two delete confirmations every vault-object page shows: one for a folder,
 * one for a selection. Both warn that a delete reaches into the subtree, since
 * nothing on screen says the folder holds anything.
 */
export function folderDeleteMessages({
  t,
  prefix,
  folders,
  itemIdsInFolderTree,
  noteFor = () => null,
}: FolderDeleteMessagesInput): {
  folderDeleteMessage: (folderId: string) => string;
  bulkDeleteMessage: (ids: string[]) => string;
} {
  const sentences = (...parts: (string | null)[]) => parts.filter(Boolean).join(" ");
  return {
    folderDeleteMessage: (folderId) => {
      const nested = itemIdsInFolderTree(folderId);
      return nested.length === 0
        ? t(`${prefix}.confirmDeleteFolder.messageEmpty`)
        : sentences(t(`${prefix}.confirmDeleteFolder.message`, { count: nested.length }), noteFor(nested));
    },
    bulkDeleteMessage: (ids) => {
      const nested = new Set(
        ids.filter((id) => folders.some((f) => f.id === id)).flatMap(itemIdsInFolderTree),
      );
      // An item selected in its own right is already in the first count.
      for (const id of ids) nested.delete(id);
      return sentences(
        t(`${prefix}.confirmDelete.message`, { count: ids.length }),
        nested.size === 0 ? null : t(`${prefix}.confirmDelete.folderCascade`, { count: nested.size }),
        noteFor([...ids, ...nested]),
      );
    },
  };
}
