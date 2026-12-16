import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useKnownHostStore } from "@/stores/knownHostStore";
import { useVaultStore } from "@/stores/vaultStore";
import { useAccessibleVaultIds } from "@/hooks/useAccessibleVaultIds";
import { useVaultOptions } from "@/hooks/useVaultOptions";
import { useUIStore } from "@/stores/uiStore";
import { usePermissions } from "@/hooks/usePermission";
import { useDragSelection } from "@/hooks/useDragSelection";
import { useListKeyNav } from "@/hooks/useListKeyNav";
import { usePageBulkActions } from "@/hooks/usePageBulkActions";
import { whenWritable } from "@/services/previewGuard";
import { DragSelectSurface } from "@/components/shared/DragSelectSurface";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { EmptyState } from "@/components/shared/EmptyState";
import { SectionHeader } from "@/components/shared/SectionHeader";
import { cardGridProps } from "@/components/shared/cardGrid";
import { KnownHostCard } from "./KnownHostCard";
import { KnownHostsToolbar } from "./KnownHostsToolbar";
import { HostAuthoritiesSection } from "./HostAuthoritiesSection";
import type { KnownHost, VaultOption } from "@/types";
import type { SortMode } from "@/components/shared/ToolbarViewControls";
import { sortByMode } from "@/utils/sortMode";
import { useSearchMatcher } from "@/utils/search";

export default function KnownHostsPage() {
  const { t } = useTranslation();
  const { knownHosts, loadKnownHosts, removeKnownHost, moveKnownHostVault, copyKnownHostVault } =
    useKnownHostStore();

  const setOmniOpen = useUIStore((s) => s.setOmniOpen);
  const selectedVaultIds = useVaultStore((s) => s.selectedVaultIds);
  const accessibleVaultIds = useAccessibleVaultIds();
  const can = usePermissions();

  const [search, setSearch] = useState("");
  const layoutMode = useUIStore((s) => s.knownHostsLayoutMode);
  const setLayoutMode = useUIStore((s) => s.setKnownHostsLayoutMode);
  const [sortMode, setSortMode] = useState<SortMode>("name-asc");
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<string[] | null>(null);

  const canEdit = selectedVaultIds.some((vid) => can("EDIT_CONNECTIONS", vid));

  const vaultOptions = useVaultOptions({ includeUnlinkedTeams: false });

  const q = search.trim();
  const match = useSearchMatcher(q);

  const filtered = useMemo(() => {
    const visible = knownHosts.filter((h) => {
      const hvid = h.vault_id ?? "personal";
      if (accessibleVaultIds.length > 0 && !accessibleVaultIds.includes(hvid)) return false;
      return match(h.host, h.name);
    });
    return sortByMode(visible, sortMode, (h) => h.host + h.port);
  }, [knownHosts, match, sortMode, accessibleVaultIds]);

  const orderedIds = useMemo(() => filtered.map((h) => h.id), [filtered]);

  const {
    selectedIdSet,
    selectionAreaRef,
    itemAreaRef,
    dragBox,
    handleItemSelect,
    handleSelectionAreaMouseDown,
    selectSingle,
    setSelection,
  } = useDragSelection(orderedIds);

  const { focusedId } = useListKeyNav({
    orderedIds,
    selectedIdSet,
    selectSingle,
    setSelection,
    itemAreaRef,
    layoutMode,
    onEscape: () => setSelection([]),
    onSearch: () => setOmniOpen(true),
  });

  useEffect(() => { loadKnownHosts(); }, []);

  usePageBulkActions({
    navItem: "known-hosts",
    filteredIds: orderedIds,
    selectedIdSet,
    setSelection,
    onDelete: (ids) => setConfirmDeleteIds(ids),
  });

  const handleDelete = useCallback(whenWritable((ids: string[]) => setConfirmDeleteIds(ids)), []);

  const confirmDelete = async () => {
    if (!confirmDeleteIds) return;
    await Promise.all(confirmDeleteIds.map((id) => removeKnownHost(id)));
    setConfirmDeleteIds(null);
  };

  const otherVaultsFor = (host: KnownHost): VaultOption[] => {
    const currentVaultId = host.vault_id ?? "personal";
    return vaultOptions.filter((v) => v.id !== currentVaultId);
  };

  const selectedCount = selectedIdSet.size;

  return (
    <div className="flex flex-col h-full chrome-canvas">
      <KnownHostsToolbar
        search={search}
        onSearchChange={setSearch}
        layoutMode={layoutMode}
        onLayoutModeChange={setLayoutMode}
        sortMode={sortMode}
        onSortModeChange={setSortMode}
        selectedCount={selectedCount}
        onDeleteSelected={canEdit && selectedCount > 0 ? () => handleDelete([...selectedIdSet]) : undefined}
      />

      <DragSelectSurface
        selectionAreaRef={selectionAreaRef}
        onMouseDown={handleSelectionAreaMouseDown}
        dragBox={dragBox}
        className="flex-1 flex flex-col overflow-y-auto px-(--page-gutter) pt-5 pb-9"
        onClick={() => { /* deselect handled by useDragSelection */ }}
      >
        <div className="flex-1 flex flex-col">
          {filtered.length === 0 ? (
            <EmptyState
              icon={q ? "lucide:search-x" : "lucide:fingerprint-pattern"}
              title={q ? t("knownHosts.page.noSearchResults") : t("knownHosts.page.emptyTitle")}
              body={q ? undefined : t("knownHosts.page.emptyBody")}
            />
          ) : (
            <>
              <SectionHeader label={t("layout.nav.known-hosts")} count={filtered.length} />
              <div ref={itemAreaRef} {...cardGridProps(layoutMode, "wide")}>
                {filtered.map((host) => (
                  <KnownHostCard
                    key={host.id}
                    host={host}
                    isSelected={selectedIdSet.has(host.id)}
                    isFocused={focusedId === host.id}
                    isList={layoutMode === "list"}
                    canEdit={canEdit}
                    otherVaults={otherVaultsFor(host)}
                    onSelect={(e) => handleItemSelect(host.id, e as React.MouseEvent<HTMLDivElement>)}
                    onDelete={() => handleDelete([host.id])}
                    onMoveVault={whenWritable((vaultId: string) => moveKnownHostVault(host.id, vaultId))}
                    onCopyVault={whenWritable((vaultId: string) => copyKnownHostVault(host.id, vaultId))}
                  />
                ))}
              </div>
            </>
          )}
          <HostAuthoritiesSection
            className="mt-8 p-4 rounded-xl bg-(--t-bg-card)"
            rowSurface="bg-(--t-bg-elevated)"
            canEdit
            filter={(a) => match(a.patterns, a.comment)}
          />
        </div>
      </DragSelectSurface>

      {confirmDeleteIds && (
        <ConfirmModal
          title={t("knownHosts.page.confirmDelete.title", { count: confirmDeleteIds.length })}
          message={t("knownHosts.page.confirmDelete.message", { count: confirmDeleteIds.length })}
          confirmLabel={t("common.action.delete")}
          onConfirm={confirmDelete}
          onCancel={() => setConfirmDeleteIds(null)}
        />
      )}
    </div>
  );
}
