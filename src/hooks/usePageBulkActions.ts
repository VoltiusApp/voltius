import { useWindowView, useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { useEffect, useRef } from "react";
import type { NavItem } from "@/stores/uiStore";
import { isNavPageVisible } from "@/utils/navPageVisible";
import { requestRename } from "@/hooks/useInlineRename";
import { refuseWhilePreviewing } from "@/services/previewGuard";

interface Options {
  navItem: NavItem;
  filteredIds: string[];
  selectedIdSet: Set<string>;
  setSelection: (ids: string[]) => void;
  /** Called with the selected IDs when Delete fires. Omit to disable the shortcut on this page. */
  onDelete?: (selectedIds: string[]) => void;
}

/**
 * Registers the voltius:select-all, voltius:delete and voltius:rename window events for a
 * page that uses drag selection. The ref pattern means listeners are set up
 * once per navItem and always read the latest state without re-registering.
 */
export function usePageBulkActions({ navItem, filteredIds, selectedIdSet, setSelection, onDelete }: Options) {
  const view = useWindowView();
  const scope = useWorkspaceWindow();
  const ref = useRef({ filteredIds, selectedIdSet, setSelection, onDelete });
  ref.current = { filteredIds, selectedIdSet, setSelection, onDelete };

  useEffect(() => {
    const handleSelectAll = () => {
      if (!isNavPageVisible(navItem, scope)) return;
      ref.current.setSelection(ref.current.filteredIds);
    };
    view.addEventListener("voltius:select-all", handleSelectAll);
    return () => view.removeEventListener("voltius:select-all", handleSelectAll);
  }, [navItem, view, scope]);

  useEffect(() => {
    const handleDelete = () => {
      if (!isNavPageVisible(navItem, scope)) return;
      const { onDelete: cb, selectedIdSet: sel } = ref.current;
      if (!cb) return;
      const ids = [...sel];
      if (ids.length > 0 && !refuseWhilePreviewing()) cb(ids);
    };
    view.addEventListener("voltius:delete", handleDelete);
    return () => view.removeEventListener("voltius:delete", handleDelete);
  }, [navItem, view, scope]);

  useEffect(() => {
    const handleRename = () => {
      if (!isNavPageVisible(navItem, scope)) return;
      const sel = ref.current.selectedIdSet;
      if (sel.size === 1 && !refuseWhilePreviewing()) requestRename([...sel][0]);
    };
    view.addEventListener("voltius:rename", handleRename);
    return () => view.removeEventListener("voltius:rename", handleRename);
  }, [navItem, view, scope]);
}
