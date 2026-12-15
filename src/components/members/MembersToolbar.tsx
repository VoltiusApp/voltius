import { useTranslation } from "react-i18next";
import { ToolbarViewControls } from "@/components/shared/ToolbarViewControls";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import type { LayoutMode, SortMode } from "@/components/shared/ToolbarViewControls";
import type { MembersPanel } from "@/stores/uiStore";
import { useGreyedUnless } from "@/hooks/useGreyedUnless";

export interface MembersToolbarProps {
  search: string;
  onSearchChange: (v: string) => void;
  layoutMode: LayoutMode;
  onLayoutModeChange: (v: LayoutMode) => void;
  sortMode: SortMode;
  onSortModeChange: (v: SortMode) => void;
  canInvite: boolean;
  activePanel: MembersPanel | "detail" | null;
  onTogglePanel: (panel: MembersPanel) => void;
  pendingCount?: number;
  canManageRoles?: boolean;
  canManageVault?: boolean;
  selectedCount: number;
  vaultTabs?: { id: string; name: string }[];
  primaryVaultId: string | null;
  onSelectVault: (id: string) => void;
}

export function MembersToolbar({
  search, onSearchChange,
  layoutMode, onLayoutModeChange,
  sortMode, onSortModeChange,
  canInvite, activePanel, onTogglePanel,
  pendingCount,
  canManageRoles, canManageVault,
  selectedCount,
  vaultTabs, primaryVaultId, onSelectVault,
}: MembersToolbarProps) {
  const { t } = useTranslation();
  const greyedUnless = useGreyedUnless();
  return (
    <div className="flex items-center gap-2 px-(--page-gutter) py-2.5 shrink-0 chrome-toolbar">
      <div className="flex items-center gap-2 min-w-0">
        {vaultTabs && vaultTabs.length > 1 && (
          <div className="flex items-center gap-1 shrink-0">
            {vaultTabs.map(({ id, name }) => (
              <button
                key={id}
                onClick={() => onSelectVault(id)}
                className="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors"
                style={{
                  background: id === primaryVaultId ? "var(--t-accent)" : "var(--t-bg-elevated)",
                  color: id === primaryVaultId ? "#fff" : "var(--t-text-dim)",
                }}
              >
                {name}
              </button>
            ))}
          </div>
        )}

        <ToolbarViewControls
          search={search}
          onSearchChange={onSearchChange}
          filterPlaceholder={t("members.toolbar.filterPlaceholder")}
          filterShortcutId="filter"
          layoutMode={layoutMode}
          onLayoutModeChange={onLayoutModeChange}
          sortMode={sortMode}
          onSortModeChange={onSortModeChange}
          extraSortOptions={[{ value: "role-asc", label: t("members.toolbar.sortByRole"), icon: "lucide:shield" }]}
          filterWidth={176}
        />
      </div>

      <div className="ml-auto flex items-center gap-2 shrink-0">
        {selectedCount > 1 && (
          <span className="text-xs text-(--t-text-dim) shrink-0">
            {t("members.toolbar.selectedCount", { count: selectedCount })}
          </span>
        )}

        {canManageVault !== undefined && (
          <ToolbarButton pressed={activePanel === "security"} icon="lucide:shield-check" label={t("members.security.button")} onClick={() => onTogglePanel("security")} {...greyedUnless(canManageVault)} />
        )}
        {canManageRoles !== undefined && (
          <ToolbarButton pressed={activePanel === "roles"} icon="lucide:shield" label={t("members.roles")} onClick={() => onTogglePanel("roles")} {...greyedUnless(canManageRoles)} />
        )}

        <ToolbarButton
          variant="accent"
          pressed={activePanel === "invite"}
          icon="lucide:user-plus"
          label={t("members.toolbar.inviteBtn")}
          onClick={() => onTogglePanel("invite")}
          {...greyedUnless(canInvite)}
        >
          {!!pendingCount && (
            <span
              className="absolute -top-1.5 -right-1.5 flex items-center justify-center text-2xs font-semibold rounded-full min-w-[16px] h-4 px-0.5"
              style={{ background: "var(--t-status-error)", color: "#fff" }}
            >
              {pendingCount}
            </span>
          )}
        </ToolbarButton>
      </div>
    </div>
  );
}
