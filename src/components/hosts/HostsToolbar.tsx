import { useTranslation } from "react-i18next";
import { ToolbarViewControls, type LayoutMode, type SortMode } from "@/components/shared/ToolbarViewControls";
import { ToolbarDropdown } from "@/components/shared/ToolbarDropdown";
import { useToolbarResize } from "@/hooks/useToolbarResize";
import { useRipple } from "@/hooks/useRipple";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { preferredShellSetting, useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { allowedShells, pickShell } from "@/services/local";
import { usePolicyLock, usePolicyRange } from "@/stores/policyStore";
import { RangeNote } from "@/components/shared/ManagedNote";
import { useUIContributions } from "@/hooks/useUIContributions";
import { useLocalShellsState } from "@/hooks/useLocalShells";
import { IMPORTERS } from "@/services/import-export/importers";
import { useIsMobile } from "@/utils/platform";

const SYSTEM_SHELL = "";

interface HomeToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  onCreateHost: () => void;
  onCreateFolder: () => void;
  onCreateSerial?: () => void;
  canCreate?: boolean;
  newFolderBlocked?: string;
  onOpenLocalTerminal: () => void;
  onOpenSerial: () => void;
  onOpenImportExport: (mode: "import" | "export", opts?: { source?: string; autoTrigger?: boolean }) => void;
  layoutMode: LayoutMode;
  onLayoutModeChange: (value: LayoutMode) => void;
  sortMode: SortMode;
  onSortModeChange: (value: SortMode) => void;
  availableTags?: string[];
  tagCounts?: Record<string, number>;
  tagFilter?: string[];
  onTagFilterChange?: (tags: string[]) => void;
  onRenameTag?: (oldName: string, newName: string) => Promise<void>;
  onDeleteTag?: (name: string) => Promise<void>;
  allFolders?: boolean;
  /** Left out where there are no folders to look into. */
  onAllFoldersChange?: (value: boolean) => void;
}

export function HomeToolbar({
  search,
  onSearchChange,
  onCreateHost,
  onCreateFolder,
  onCreateSerial,
  onOpenLocalTerminal,
  onOpenSerial,
  onOpenImportExport,
  canCreate = true,
  newFolderBlocked,
  layoutMode,
  onLayoutModeChange,
  sortMode,
  onSortModeChange,
  availableTags,
  tagCounts,
  tagFilter,
  onTagFilterChange,
  onRenameTag,
  onDeleteTag,
  allFolders,
  onAllFoldersChange,
}: HomeToolbarProps) {
  const { t } = useTranslation();
  const { compact, rowRef, leftRef, rightRef } = useToolbarResize();
  const { createRipple: rippleSerial, rippleEls: ripplesSerial } = useRipple();
  const pluginHostMenuItems = useUIContributions("home.toolbar.hostMenu");

  const newHostItems = [
    ...(canCreate && onCreateSerial ? [{ label: t("hosts.toolbar.newSerialHost"), icon: "lucide:ethernet-port", onClick: onCreateSerial }] : []),
    { label: t("hosts.toolbar.newFolder"), icon: "lucide:folder-plus", onClick: onCreateFolder, disabledReason: newFolderBlocked },
    ...pluginHostMenuItems,
  ];

  const { shells, detecting } = useLocalShellsState();
  const preferredShell = preferredShellSetting.use();
  const setPreferredShell = useTerminalSettingsStore((s) => s.setPreferredShell);
  const shellLocked = usePolicyLock(preferredShellSetting.key).locked;
  const shellRange = usePolicyRange(preferredShellSetting.key);
  const shellNamed = (entry: string) => allowedShells(shells, [entry])[0];
  const shellOptions = shells.length
    ? shells.map((s) => ({ value: s.path, label: s.name }))
    : (shellLocked || shellRange) && !detecting
      ? [{ value: SYSTEM_SHELL, label: t("hosts.toolbar.systemShell") }]
      : [];
  // Android sandbox can't spawn a local PTY — hide the local-terminal launcher.
  const isMobile = useIsMobile();

  return (
    <>
      <div ref={rowRef} className="flex items-center gap-2 px-(--bar-gutter) py-2.5 chrome-toolbar">
        <div ref={leftRef} className="flex items-center gap-1.5">
          <ToolbarViewControls
            search={search}
            onSearchChange={onSearchChange}
            filterPlaceholder={t("hosts.toolbar.filterPlaceholder")}
            filterShortcutId="filter"
            filterWidth={176}
            layoutMode={layoutMode}
            onLayoutModeChange={onLayoutModeChange}
            sortMode={sortMode}
            onSortModeChange={onSortModeChange}
            customOrder
            availableTags={availableTags}
            tagCounts={tagCounts}
            tagFilter={tagFilter}
            onTagFilterChange={onTagFilterChange}
            onRenameTag={onRenameTag}
            onDeleteTag={onDeleteTag}
          />
          {onAllFoldersChange && (
            <ToolbarButton
              icon="lucide:folder-tree"
              label={t("hosts.toolbar.allFolders")}
              aria-label={t("hosts.toolbar.allFolders")}
              compact
              pressed={allFolders}
              onClick={() => onAllFoldersChange(!allFolders)}
            />
          )}
        </div>

        <div ref={rightRef} className="ml-auto flex items-center gap-2 shrink-0">
          {/* Android sandbox has no /dev/tty* access — hide serial console. */}
          {!isMobile && (
            <ToolbarButton
              icon="lucide:ethernet-port"
              label={t("hosts.toolbar.serial")}
              compact={compact}
              className="overflow-hidden"
              onPointerDown={rippleSerial}
              onClick={onOpenSerial}
              title={t("hosts.toolbar.openSerialConsole")}
            >
              {ripplesSerial}
            </ToolbarButton>
          )}

          {!isMobile && (
            <ToolbarDropdown
              icon="lucide:terminal"
              label={compact ? undefined : t("hosts.toolbar.terminal")}
              value={pickShell(shells, preferredShell)?.path ?? SYSTEM_SHELL}
              options={shellOptions}
              menuNote={shellRange && <RangeNote range={shellRange} format={(e) => shellNamed(String(e))?.name ?? String(e)} />}
              menuLocked={shellLocked ? t("common.policy.managed") : undefined}
              menuWidth={200}
              align="right"
              onAction={onOpenLocalTerminal}
              onChange={(v) => v !== SYSTEM_SHELL && setPreferredShell(v)}
            />
          )}

          <div className="w-px h-5 self-center bg-(--t-border) mx-1" />

          <ToolbarDropdown
            icon="lucide:arrow-up-down"
            label={compact ? undefined : t("hosts.toolbar.importExport")}
            onAction={() => onOpenImportExport("import")}
            items={[
              { label: t("hosts.toolbar.import"), icon: "lucide:download", onClick: () => onOpenImportExport("import") },
              { label: t("hosts.toolbar.export"), icon: "lucide:upload", onClick: () => onOpenImportExport("export") },
              { separator: true },
              {
                label: t("hosts.toolbar.importFrom"),
                icon: "lucide:file-input",
                children: IMPORTERS.map((imp) => ({
                  label: imp.label,
                  icon: imp.icon,
                  onClick: () => onOpenImportExport("import", { source: imp.key, autoTrigger: !!imp.autoExtract }),
                })),
              },
            ]}
            align="right"
            menuWidth={190}
          />

          <ToolbarDropdown
            icon="lucide:plus"
            label={compact ? undefined : t("hosts.toolbar.newHost")}
            onAction={onCreateHost}
            items={newHostItems}
            align="right"
            disabled={!canCreate}
            menuWidth={202}
            variant="accent"
          />
        </div>
      </div>
    </>
  );
}
