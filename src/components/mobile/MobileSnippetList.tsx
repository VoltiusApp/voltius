import { useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { useAllSnippetFolders } from "@/hooks/useAllSnippetFolders";
import { useRunnableSnippets } from "@/hooks/useAllSnippets";
import { useMobileFolderScope } from "@/components/mobile/folders/useMobileFolderScope";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { runSnippetIntoSessions } from "@/services/snippetRun";
import { scopeItems } from "@/components/mobile/folders/mobileFolderCore";
import { folderItemCounter } from "@/utils/folderTree";
import MobileFolderBreadcrumb from "@/components/mobile/folders/MobileFolderBreadcrumb";
import MobileFilterBar from "@/components/mobile/MobileFilterBar";
import MobileFolderRow from "@/components/mobile/folders/MobileFolderRow";
import { GhostOr } from "@/components/preview/GhostCard";
import { PreviewSubtitle } from "@/components/preview/PreviewHint";
import FolderBackTrap from "@/components/mobile/folders/FolderBackTrap";
import FolderFormSheet, { type FolderEdit } from "@/components/mobile/sheets/FolderFormSheet";
import FolderActionsSheet from "@/components/mobile/sheets/FolderActionsSheet";
import type { Snippet, Folder } from "@/types";
import { snippetMatcher } from "@/services/snippetSteps";
import { SnippetPreview } from "@/components/snippets/HighlightedScript";
import { compareStrings } from "@/utils/localeFormat";
import { refuseWhilePreviewing, snippetTarget } from "@/services/previewGuard";

export function useMobileSnippetScope() {
  return useMobileFolderScope(useAllSnippetFolders(), "snippet");
}

type MobileSnippetScope = ReturnType<typeof useMobileSnippetScope>;

interface ListProps {
  currentSessionId?: string;
  addFolderOpen?: boolean;
  onCloseAddFolder?: () => void;
}

/** Pass `scope` when the caller also needs the open folder, e.g. to create inside it. */
export default function MobileSnippetList({ scope, ...props }: ListProps & { scope?: MobileSnippetScope }) {
  return scope ? <SnippetList {...props} scope={scope} /> : <OwnScopeSnippetList {...props} />;
}

function OwnScopeSnippetList(props: ListProps) {
  return <SnippetList {...props} scope={useMobileSnippetScope()} />;
}

function SnippetList({
  currentSessionId, addFolderOpen = false, onCloseAddFolder, scope,
}: ListProps & { scope: MobileSnippetScope }) {
  const { t } = useTranslation();
  const snippets = useRunnableSnippets();
  const { inScope, nav, axisRef, openPath, folders: snFolders, folderIds: snFolderIds, targetVaultId, canEditFolder } = scope;
  const openSheet = useMobileNavStore((s) => s.openSheet);
  const setTab = useMobileNavStore((s) => s.setTab);
  const closeSheet = useMobileNavStore((s) => s.closeSheet);
  const saveFolder = useSnippetFolderStore((s) => s.saveFolder);
  const updateFolder = useSnippetFolderStore((s) => s.updateFolder);
  const deleteFolder = useSnippetFolderStore((s) => s.deleteFolder);
  const [search, setSearch] = useState("");
  const [folderSheet, setFolderSheet] = useState<Folder | null>(null);

  const foldersEnabled = !currentSessionId;

  const inVault = useMemo(
    () => snippets.filter((s) => !s.deleted_at && inScope(s)),
    [snippets, inScope],
  );
  const folderCount = useMemo(() => folderItemCounter(inVault, snFolders), [inVault, snFolders]);

  const subFolders = useMemo(
    () => (foldersEnabled ? [...nav.visibleFolders].sort((a, b) => compareStrings(a.name, b.name)) : []),
    [foldersEnabled, nav.visibleFolders],
  );

  const visible = useMemo(() => {
    const scoped = foldersEnabled ? scopeItems(inVault, nav.activeFolderId, snFolderIds) : inVault;
    return scoped.filter(snippetMatcher(search))
      .sort((a, b) => compareStrings(a.name, b.name));
  }, [foldersEnabled, inVault, nav.activeFolderId, snFolderIds, search]);

  const createFolder = (edit: FolderEdit) =>
    void saveFolder({ ...edit, object_type: "snippet", parent_folder_id: nav.activeFolderId ?? undefined, vault_id: targetVaultId });

  function runCurrent(sn: Snippet, execute: boolean) {
    if (!currentSessionId || refuseWhilePreviewing(snippetTarget(sn.id))) return;
    void runSnippetIntoSessions(sn, [currentSessionId], execute, {
      onNeedVars: (pi) => useSnippetStore.getState().setGlobalPendingInject(pi),
    });
    setTab("terminal");
    closeSheet();
  }
  function openPicker(snippetId: string, mode: "insert" | "execute") {
    if (refuseWhilePreviewing(snippetTarget(snippetId))) return;
    openSheet({ kind: "snippet-target", snippetId, mode, preselectSessionId: currentSessionId });
  }
  const onInsert = (sn: Snippet) => currentSessionId ? runCurrent(sn, false) : openPicker(sn.id, "insert");
  const onExecute = (sn: Snippet) => currentSessionId ? runCurrent(sn, true) : openPicker(sn.id, "execute");

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {foldersEnabled && openPath.map((f) => <FolderBackTrap key={f.id} onBack={nav.navigateUp} />)}
      <MobileFilterBar value={search} onChange={setSearch} attr="mobile-snippet-search"
        placeholder={t("mobile.snippets.searchPlaceholder")} clearLabel={t("mobile.hostsScreen.clearSearchAriaLabel")} />
      {foldersEnabled && <MobileFolderBreadcrumb path={nav.folderPath} onNavigate={(i) => (i < 0 ? nav.navigateToRoot() : nav.navigateTo(i))} />}
      <div ref={axisRef} data-mobile-folder-level className="flex-1 overflow-y-auto">
        {foldersEnabled && !search && subFolders.map((f) => (
          <MobileFolderRow
            key={f.id}
            folder={f}
            count={folderCount(f.id)}
            onOpen={() => nav.navigateInto(f)}
            onActions={canEditFolder(f) ? () => setFolderSheet(f) : undefined}
          />
        ))}
        {visible.length === 0 && subFolders.length === 0 && (
          <div className="flex flex-col items-center gap-2 pt-16 text-(--t-text-dim)">
            <Icon icon="lucide:braces" width={28} />
            <span className="text-sm">{search ? t("mobile.snippets.noMatches") : t("mobile.snippets.empty")}</span>
          </div>
        )}
        {visible.map((sn) => (
          <GhostOr key={sn.id} type="snippet" id={sn.id} icon="lucide:braces" name={sn.name} layout="row">
          <div className="flex items-center" data-mobile-snippet={sn.id}>
            <button className="flex-1 flex flex-col gap-0.5 px-4 py-3 text-left active:bg-(--t-bg-card) min-w-0"
              onClick={() => openPicker(sn.id, "execute")}>
              <span className="text-sm font-medium text-(--t-text-primary) truncate">{sn.name}</span>
              <PreviewSubtitle type="snippet" id={sn.id}>
                <span className="text-xs font-mono text-(--t-text-dim) truncate"><SnippetPreview snippet={sn} /></span>
              </PreviewSubtitle>
            </button>
            <button className="vt-icon-btn text-(--t-text-secondary)" data-mobile-snippet-insert={sn.id} aria-label={t("mobile.snippets.insertAriaLabel")} onClick={() => onInsert(sn)}>
              <Icon icon="lucide:arrow-down-to-line" width={18} />
            </button>
            <button className="vt-icon-btn text-(--t-accent)" data-mobile-snippet-execute={sn.id} aria-label={t("mobile.snippets.executeAriaLabel")} onClick={() => onExecute(sn)}>
              <Icon icon="lucide:play" width={18} />
            </button>
            {!currentSessionId && (
              <button className="vt-icon-btn text-(--t-text-dim)" data-mobile-snippet-more={sn.id} aria-label={t("mobile.snippets.moreAriaLabel")}
                onClick={() => openSheet({ kind: "snippet-actions", snippetId: sn.id })}>
                <Icon icon="lucide:ellipsis-vertical" width={18} />
              </button>
            )}
          </div>
          </GhostOr>
        ))}
      </div>

      {foldersEnabled && addFolderOpen && (
        <FolderFormSheet title={t("mobile.snippets.newFolderTitle")} submitLabel={t("common.action.create")} onSubmit={createFolder} onClose={() => onCloseAddFolder?.()} />
      )}
      {foldersEnabled && folderSheet && (
        <FolderActionsSheet
          folder={folderSheet}
          onSave={(edit) => void updateFolder(folderSheet.id, { ...edit, object_type: "snippet" })}
          onDelete={() => { nav.onFolderDeleted(folderSheet.id); void deleteFolder(folderSheet.id); }}
          onClose={() => setFolderSheet(null)}
        />
      )}
    </div>
  );
}
