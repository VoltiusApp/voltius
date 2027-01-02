import { Icon } from "@iconify/react";
import type { FolderLabel } from "@/utils/folderTree";

/** Names the folder of an item that is listed outside of it. */
export function FolderPill({ folder }: { folder: FolderLabel }) {
  return (
    <span title={folder.path} className="inline-flex min-w-0 max-w-40 items-center gap-1 text-2xs text-(--t-text-dim)">
      <Icon icon="lucide:folder" width={12} className="shrink-0" />
      <span className="truncate">{folder.name}</span>
    </span>
  );
}
