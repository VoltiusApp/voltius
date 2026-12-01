import { objectSyncItem } from "@/utils/objectSyncItem";
import { useCallback, useMemo, type ReactNode } from "react";
import { cardGridProps } from "@/components/shared/cardGrid";
import { EmptyState } from "@/components/shared/EmptyState";
import { SectionHeader } from "@/components/shared/SectionHeader";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { dashedCardClass } from "@/components/shared/dashedCard";
import { withGhost } from "@/components/preview/GhostCard";
import { PreviewHint } from "@/components/preview/PreviewHint";
import { identityTarget, keyTarget, whenWritableOn } from "@/services/previewGuard";
import { BaseCard } from "@/components/shared/BaseCard";
import { CardActionButton, CardMenuButton } from "@/components/shared/CardActionButton";
import { TagBadge } from "@/components/shared/TagBadge";
import type { LayoutMode } from "@/components/shared/ToolbarViewControls";
import type { SshKey, Identity, VaultOption } from "@/types";
import { useUIContributions } from "@/hooks/useUIContributions";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { usePermissions } from "@/hooks/usePermission";
import { vaultMenuItems } from "@/utils/vaultMenuItems";
import { getShortcutHint } from "@/stores/shortcutStore";
import { clipboardMenuItems } from "@/utils/clipboardMenuItems";
import { useKeyStore } from "@/stores/keyStore";
import { keyToFormData } from "@/services/keyFormData";
import { useIdentityStore, identityToFormData } from "@/stores/identityStore";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useTeamStore } from "@/stores/teamStore";
import {
  useEffectivePinned,
  useEffectivePinSource,
  nextPersonalPinValue,
} from "@/hooks/useEffectivePinned";
import { formatDate, SHORT_DATE } from "@/utils/localeFormat";
import { CertificateBadge } from "./CertificateBadge";

// ─────────────────────────────────────────────────────────────────
// Small shared display components
// ─────────────────────────────────────────────────────────────────

export function DraftCard({ icon, label }: { icon: string; label: string }) {
  return (
    <div className={`${dashedCardClass("grid")} border-(--t-accent) opacity-50`}>
      <AvatarTile icon={icon} iconSize={24} className="rounded-lg w-[3.2rem] h-[3.2rem]" iconClassName="text-(--t-text-dim)" />
      <p className="text-sm font-medium text-(--t-text-dim)">{label}</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// SSH Key cards
// ─────────────────────────────────────────────────────────────────

export function KeyCardContent({ sshKey, avatarSize, iconSize, isList, name = sshKey.name }: { sshKey: SshKey; avatarSize: number; iconSize: number; isList?: boolean; name?: ReactNode }) {
  const formattedDate = formatDate(sshKey.created_at, SHORT_DATE);
  const avatar = (
    <AvatarTile icon="lucide:key-round" iconSize={iconSize} size={avatarSize} className="rounded-lg" />
  );
  const keyType = sshKey.key_type && (
    <span className="text-xs px-1.5 py-0.5 rounded-sm font-mono shrink-0 bg-(--t-bg-elevated) text-(--t-accent)">
      {sshKey.key_type}
    </span>
  );

  if (isList) {
    return (
      <>
        {avatar}
        <p className="text-sm font-medium-bold truncate w-52 shrink-0 text-(--t-text-bright)">
          {name}
        </p>
        <div className="flex items-center gap-2 flex-1 min-w-0">
          {keyType}
          <CertificateBadge certificate={sshKey.certificate} />
          <span className="text-xs text-(--t-text-secondary) shrink-0">{formattedDate}</span>
        </div>
        {sshKey.tags.length > 0 && (
          <div className="flex items-center gap-1 shrink-0 max-w-40 overflow-hidden">
            {sshKey.tags.slice(0, 3).map((tag) => <TagBadge key={tag} tag={tag} />)}
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {avatar}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate text-(--t-text-bright)">
          {name}
        </p>
        <div className="flex items-center gap-2 mt-0.5">
          {keyType}
          <CertificateBadge certificate={sshKey.certificate} />
          <span className="text-xs text-(--t-text-secondary)">{formattedDate}</span>
        </div>
        {sshKey.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            {sshKey.tags.map((tag) => <TagBadge key={tag} tag={tag} />)}
          </div>
        )}
      </div>
    </>
  );
}

function KeyCardBody({
  sshKey, canEdit, vaults, isEditing, isSelected, isFocused, dimmed, layoutMode,
  onEdit, onDelete, onSelect, onExport, onMoveToVault, onCopyToVault,
  bulkContextMenuItems, onSectionPointerDown,
}: {
  sshKey: SshKey;
  canEdit: boolean;
  vaults: VaultOption[];
  isEditing: boolean;
  isSelected: boolean;
  isFocused?: boolean;
  dimmed?: boolean;
  layoutMode: LayoutMode;
  onEdit: (k: SshKey) => void;
  onDelete: (id: string) => void;
  onSelect: (id: string, e: React.MouseEvent<HTMLDivElement>) => void;
  onExport: (k: SshKey) => void;
  onMoveToVault?: (key: SshKey, vaultId: string) => void;
  onCopyToVault?: (key: SshKey, vaultId: string) => void;
  bulkContextMenuItems?: ContextMenuItem[];
  onSectionPointerDown?: (e: React.PointerEvent<HTMLDivElement>, id: string) => void;
}) {
  const { t } = useTranslation();
  const isList = layoutMode === "list";
  const avatarSize = isList ? 28 : 48;
  const iconSize = isList ? 14 : 24;
  const formattedDate = formatDate(sshKey.created_at, SHORT_DATE);
  const contributions = useUIContributions("key.contextMenu", sshKey);
  const isSynced = useSyncPrefsStore((s) => s.isObjectSynced(sshKey.id, "key"));
  const pinKey = useKeyStore((s) => s.pinKey);
  const pinKeyForTeam = useKeyStore((s) => s.pinKeyForTeam);
  const effPinned = useEffectivePinned(sshKey, "key");
  const pinSource = useEffectivePinSource(sshKey, "key");
  const isTeamVault = useTeamStore((s) => s.teams.some((t) => t.id === sshKey.vault_id));
  const updateKey = useKeyStore((s) => s.updateKey);
  const rename = useInlineRename(sshKey.id, canEdit, sshKey.name ?? "", (name) => { void updateKey(sshKey.id, { ...keyToFormData(sshKey), name }); });

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => [
    ...(canEdit ? [{ label: t("common.action.edit"), icon: "lucide:pencil", onClick: () => onEdit(sshKey), shortcut: "E" }] : []),
    ...rename.menuItems,
    { label: t("keychain.common.addToHost"), icon: "lucide:square-arrow-right", onClick: () => onExport(sshKey) },
    {
      label: isTeamVault
        ? (pinSource === "personal" || pinSource === "team+personal")
          ? t("keychain.cards.pin.unpinForMe")
          : pinSource === "team-hidden"
          ? t("keychain.cards.pin.showInMyView")
          : pinSource === "team"
          ? t("keychain.cards.pin.hideForMe")
          : t("keychain.cards.pin.pinForMe")
        : effPinned ? t("keychain.cards.pin.unpin") : t("keychain.cards.pin.pin"),
      icon: (pinSource === "personal" || pinSource === "team+personal" || (!isTeamVault && effPinned))
        ? "lucide:pin-off"
        : "lucide:pin",
      onClick: whenWritableOn(keyTarget(sshKey.id), () => {
        pinKey(sshKey.id, isTeamVault ? nextPersonalPinValue(pinSource) : !effPinned).catch(() => {});
      }),
      divider: true as const,
    },
    ...(canEdit && isTeamVault ? [{
      label: sshKey.pinned ? t("keychain.cards.pin.unpinForTeam") : t("keychain.cards.pin.pinForTeam"),
      icon: "lucide:users",
      onClick: whenWritableOn(keyTarget(sshKey.id), () => pinKeyForTeam(sshKey.id, !sshKey.pinned).catch(() => {})),
    }] : []),
    ...contributions.map((a, i) => ({ ...a, icon: a.icon ?? "lucide:chevron-right", divider: i === 0 })),
    ...vaultMenuItems(vaults, canEdit,
      (vId) => onMoveToVault?.(sshKey, vId),
      (vId) => onCopyToVault?.(sshKey, vId),
      t,
    ),
    {
      ...objectSyncItem(isSynced, t),
      onClick: () => useSyncPrefsStore.getState().toggleExcluded(sshKey.id),
      divider: true,
    },
    ...clipboardMenuItems(t),
    ...(canEdit ? [{ label: t("common.action.delete"), icon: "lucide:trash-2", onClick: () => onDelete(sshKey.id), danger: true, divider: true, shortcut: getShortcutHint("delete") }] : []),
  ], [canEdit, rename.menuItems, sshKey, contributions, vaults, isSynced, pinKey, pinKeyForTeam, effPinned, pinSource, isTeamVault, onEdit, onDelete, onExport, onMoveToVault, onCopyToVault, t]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => onSectionPointerDown?.(e, sshKey.id),
    [onSectionPointerDown, sshKey.id],
  );

  return (
    <BaseCard
      data-card
      isList={isList}
      glass={!isList}
      isEditing={isEditing}
      isSelected={isSelected}
      isFocused={isFocused}
      className={dimmed ? "opacity-50" : ""}
      data-selectable-id={sshKey.id}
      onPointerDown={onSectionPointerDown ? handlePointerDown : undefined}
      onClick={(e) => onSelect(sshKey.id, e)}
      onDoubleClick={() => onEdit(sshKey)}
      bulkContextMenuItems={bulkContextMenuItems}
      contextMenuItems={contextMenuItems}
    >
      {isList ? (
        <>
          <KeyCardContent sshKey={sshKey} avatarSize={avatarSize} iconSize={iconSize} isList name={rename.editor ?? sshKey.name} />
          <div className="flex items-center gap-1 shrink-0">
            <PreviewHint type="key" id={sshKey.id} layout="list" />
            {!isSynced && (
              <span title={t("common.objectSync.notSynced")} className="text-(--t-text-dim) flex items-center">
                <Icon icon="lucide:cloud-off" width={18} />
              </span>
            )}
            {canEdit && <CardActionButton icon="lucide:pencil" title={t("common.action.edit")} onClick={() => onEdit(sshKey)} />}
            {canEdit && <CardActionButton icon="lucide:trash-2" title={t("common.action.delete")} onClick={() => onDelete(sshKey.id)} danger />}
            <CardMenuButton />
          </div>
        </>
      ) : (
        <div className="flex-1 min-w-0 self-start flex flex-col gap-2.5">
          <div className="flex items-start gap-2 min-w-0">
            <AvatarTile icon="lucide:key-round" iconSize={16} size={30} className="rounded-lg" />
            <div className="flex flex-col gap-0.5 flex-1 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <p className="text-sm font-bold truncate flex-1 min-w-0 text-(--t-text-bright)">
                  {rename.editor ?? sshKey.name}
                </p>
                {sshKey.key_type && (
                  <span className="shrink-0 px-1.5 py-0.5 rounded-md text-[11px] font-mono bg-(--t-bg-input) text-(--t-text-dim) border border-(--t-border)">
                    {sshKey.key_type}
                  </span>
                )}
                <PreviewHint type="key" id={sshKey.id} layout="grid" />
                {!isSynced && (
                  <span title={t("common.objectSync.notSynced")} className="shrink-0 text-(--t-text-dim) flex items-center">
                    <Icon icon="lucide:cloud-off" width={14} />
                  </span>
                )}
              </div>
              <p className="text-xs truncate text-(--t-text-muted)">{t("keychain.cards.addedOn", { date: formattedDate })}</p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 -mt-0.5">
            <div className="flex items-center gap-1 min-w-0 overflow-hidden">
              <CertificateBadge certificate={sshKey.certificate} />
              {sshKey.tags.slice(0, 3).map((tag) => (
                <TagBadge key={tag} tag={tag} className="rounded-md shrink-0 py-0 text-[10px]" />
              ))}
              {sshKey.tags.length > 3 && (
                <span className="text-[10px] text-(--t-text-dim) shrink-0">+{sshKey.tags.length - 3}</span>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {canEdit && <CardActionButton icon="lucide:pencil" title={t("common.action.edit")} reveal={false} onClick={() => onEdit(sshKey)} />}
              <CardMenuButton />
            </div>
          </div>
        </div>
      )}
    </BaseCard>
  );
}

const KeyCard = withGhost(KeyCardBody, (p) => ({
  type: "key", id: p.sshKey.id, icon: "lucide:key-round", name: p.sshKey.name ?? "", layout: p.layoutMode,
}));

export function KeySection({
  keys, showDraft, editingId, selectedIdSet, focusedId, dimmedIds, layoutMode,
  vaultOptions, label,
  onAdd, onEdit, onDelete, onSelect, onExport,
  onMoveToVault, onCopyToVault,
  bulkContextMenuItems, onPointerDown,
}: {
  keys: SshKey[];
  showDraft: boolean;
  editingId: string | null;
  selectedIdSet: Set<string>;
  focusedId?: string | null;
  /** Ids sitting in a pending cut, rendered dimmed. */
  dimmedIds?: Set<string>;
  layoutMode: LayoutMode;
  /** All available vault options (id = storedId / teamId or "personal") */
  vaultOptions?: VaultOption[];
  label?: string;
  onAdd?: () => void;
  onEdit: (k: SshKey) => void;
  onDelete: (id: string) => void;
  onSelect: (id: string, e: React.MouseEvent<HTMLDivElement>) => void;
  onExport: (k: SshKey) => void;
  onMoveToVault?: (key: SshKey, vaultId: string) => void;
  onCopyToVault?: (key: SshKey, vaultId: string) => void;
  bulkContextMenuItems?: ContextMenuItem[];
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>, id: string) => void;
}) {
  const { t } = useTranslation();
  // usePermissions called ONCE at section level, not per card
  const can = usePermissions();

  const otherVaultsMap = useMemo(() => {
    const map: Record<string, VaultOption[]> = {};
    const opts = vaultOptions ?? [];
    for (const k of keys) {
      const vid = k.vault_id ?? "personal";
      if (!map[vid]) map[vid] = opts.filter((v) => v.id !== vid);
    }
    return map;
  }, [vaultOptions, keys]);

  if (keys.length === 0 && !showDraft) {
    return (
      <EmptyState
        size="section"
        icon="lucide:key-round"
        title={t("keychain.cards.keySection.emptyTitle")}
        body={t("keychain.cards.keySection.emptyDescription")}
        action={onAdd && { label: t("keychain.cards.keySection.addButton"), onClick: onAdd }}
      />
    );
  }

  return (
    <div>
      <SectionHeader label={label ?? t("keychain.cards.sshKeysLabel")} count={keys.length} />
      <div {...cardGridProps(layoutMode, "card")}>
        {showDraft && <DraftCard icon="lucide:key-round" label={t("keychain.toolbar.newKey")} />}
        {keys.map((k) => {
          const vaultId = k.vault_id ?? "personal";
          const canEdit = can("EDIT_KEYS", vaultId, k.id);
          return (
            <KeyCard
              key={k.id}
              sshKey={k}
              canEdit={canEdit}
              vaults={otherVaultsMap[vaultId] ?? []}
              isEditing={editingId === k.id}
              isSelected={selectedIdSet.has(k.id)}
              isFocused={focusedId === k.id}
              dimmed={dimmedIds?.has(k.id)}
              layoutMode={layoutMode}
              onEdit={onEdit}
              onDelete={onDelete}
              onSelect={onSelect}
              onExport={onExport}
              onMoveToVault={onMoveToVault}
              onCopyToVault={onCopyToVault}
              bulkContextMenuItems={bulkContextMenuItems}
              onSectionPointerDown={onPointerDown}
            />
          );
        })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// Identity cards
// ─────────────────────────────────────────────────────────────────

function IdentityCardBody({
  identity, linkedKey, canEdit, vaults,
  isEditing, isSelected, isFocused, dimmed, layoutMode,
  onEdit, onDelete, onSelect, onMoveToVault, onCopyToVault,
  bulkContextMenuItems, onSectionPointerDown,
}: {
  identity: Identity;
  linkedKey: SshKey | undefined;
  canEdit: boolean;
  vaults: VaultOption[];
  isEditing: boolean;
  isSelected: boolean;
  isFocused?: boolean;
  dimmed?: boolean;
  layoutMode: LayoutMode;
  onEdit: (i: Identity) => void;
  onDelete: (id: string) => void;
  onSelect: (id: string, e: React.MouseEvent<HTMLDivElement>) => void;
  onMoveToVault?: (identity: Identity, vaultId: string) => void;
  onCopyToVault?: (identity: Identity, vaultId: string) => void;
  bulkContextMenuItems?: ContextMenuItem[];
  onSectionPointerDown?: (e: React.PointerEvent<HTMLDivElement>, id: string) => void;
}) {
  const { t } = useTranslation();
  const contributions = useUIContributions("identity.contextMenu", identity);
  const isSynced = useSyncPrefsStore((s) => s.isObjectSynced(identity.id, "identity"));
  const pinIdentity = useIdentityStore((s) => s.pinIdentity);
  const pinIdentityForTeam = useIdentityStore((s) => s.pinIdentityForTeam);
  const effPinned = useEffectivePinned(identity, "identity");
  const pinSource = useEffectivePinSource(identity, "identity");
  const isTeamVault = useTeamStore((s) => s.teams.some((t) => t.id === identity.vault_id));
  const updateIdentity = useIdentityStore((s) => s.updateIdentity);
  const identityName = identity.name ?? identity.username;
  const rename = useInlineRename(identity.id, canEdit, identityName, (name) => { void updateIdentity(identity.id, { ...identityToFormData(identity), name }); });
  const formattedDate = formatDate(identity.created_at, SHORT_DATE);

  const isList = layoutMode === "list";
  const avatarSize = isList ? 28 : 48;
  const iconSize = isList ? 14 : 24;

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => [
    ...(canEdit ? [{ label: t("common.action.edit"), icon: "lucide:pencil", onClick: () => onEdit(identity), shortcut: "E" }] : []),
    ...rename.menuItems,
    {
      label: isTeamVault
        ? (pinSource === "personal" || pinSource === "team+personal")
          ? t("keychain.cards.pin.unpinForMe")
          : pinSource === "team-hidden"
          ? t("keychain.cards.pin.showInMyView")
          : pinSource === "team"
          ? t("keychain.cards.pin.hideForMe")
          : t("keychain.cards.pin.pinForMe")
        : effPinned ? t("keychain.cards.pin.unpin") : t("keychain.cards.pin.pin"),
      icon: (pinSource === "personal" || pinSource === "team+personal" || (!isTeamVault && effPinned))
        ? "lucide:pin-off"
        : "lucide:pin",
      onClick: whenWritableOn(identityTarget(identity.id), () => {
        pinIdentity(identity.id, isTeamVault ? nextPersonalPinValue(pinSource) : !effPinned).catch(() => {});
      }),
      divider: true as const,
    },
    ...(canEdit && isTeamVault ? [{
      label: identity.pinned ? t("keychain.cards.pin.unpinForTeam") : t("keychain.cards.pin.pinForTeam"),
      icon: "lucide:users",
      onClick: whenWritableOn(identityTarget(identity.id), () => pinIdentityForTeam(identity.id, !identity.pinned).catch(() => {})),
    }] : []),
    ...contributions.map((a, i) => ({ ...a, icon: a.icon ?? "lucide:chevron-right", divider: i === 0 })),
    ...vaultMenuItems(vaults, canEdit,
      (vId) => onMoveToVault?.(identity, vId),
      (vId) => onCopyToVault?.(identity, vId),
      t,
    ),
    {
      ...objectSyncItem(isSynced, t),
      onClick: () => useSyncPrefsStore.getState().toggleExcluded(identity.id),
      divider: true,
    },
    ...clipboardMenuItems(t),
    ...(canEdit ? [{ label: t("common.action.delete"), icon: "lucide:trash-2", onClick: () => onDelete(identity.id), danger: true, divider: true, shortcut: getShortcutHint("delete") }] : []),
  ], [canEdit, rename.menuItems, identity, contributions, vaults, isSynced, pinIdentity, pinIdentityForTeam, effPinned, pinSource, isTeamVault, onEdit, onDelete, onMoveToVault, onCopyToVault, t]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => onSectionPointerDown?.(e, identity.id),
    [onSectionPointerDown, identity.id],
  );

  return (
    <BaseCard
      data-card
      data-selectable-id={identity.id}
      isList={isList}
      glass={!isList}
      isEditing={isEditing}
      isSelected={isSelected}
      isFocused={isFocused}
      className={dimmed ? "opacity-50" : ""}
      onPointerDown={onSectionPointerDown ? handlePointerDown : undefined}
      onClick={(e) => onSelect(identity.id, e)}
      onDoubleClick={() => onEdit(identity)}
      bulkContextMenuItems={bulkContextMenuItems}
      contextMenuItems={contextMenuItems}
    >
      {isList ? (
        <>
          <AvatarTile icon="lucide:id-card" iconSize={iconSize} size={avatarSize} className="rounded-lg" />
          <p className="text-sm font-medium-bold truncate w-52 shrink-0 text-(--t-text-bright)">
            {rename.editor ?? identityName}
          </p>
          <div className="flex items-center gap-2 flex-1 min-w-0">
            {identity.name && (
              <span className="text-xs truncate text-(--t-text-secondary)">
                {identity.username}
              </span>
            )}
            {linkedKey ? (
              <span className="flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-sm shrink-0 bg-(--t-bg-elevated) text-(--t-text-dim)">
                <Icon icon="lucide:key-round" width={10} />
                {linkedKey.name ?? t("common.entity.key")}
              </span>
            ) : (
              <span className="text-xs px-1.5 py-0.5 rounded-sm shrink-0 bg-(--t-bg-elevated) text-(--t-text-dim)">
                {t("keychain.cards.passwordBadge")}
              </span>
            )}
            <span className="text-xs text-(--t-text-secondary) shrink-0">{formattedDate}</span>
          </div>
          {identity.tags.length > 0 && (
            <div className="flex items-center gap-1 shrink-0 max-w-40 overflow-hidden">
              {identity.tags.slice(0, 3).map((tag) => <TagBadge key={tag} tag={tag} />)}
            </div>
          )}
          <div className="flex items-center gap-1 shrink-0">
            <PreviewHint type="identity" id={identity.id} layout="list" />
            {!isSynced && (
              <span title={t("common.objectSync.notSynced")} className="text-(--t-text-dim) flex items-center">
                <Icon icon="lucide:cloud-off" width={18} />
              </span>
            )}
            {canEdit && <CardActionButton icon="lucide:pencil" title={t("common.action.edit")} onClick={() => onEdit(identity)} />}
            {canEdit && <CardActionButton icon="lucide:trash-2" title={t("common.action.delete")} onClick={() => onDelete(identity.id)} danger />}
            <CardMenuButton />
          </div>
        </>
      ) : (
        <div className="flex-1 min-w-0 self-start flex flex-col gap-2.5">
          <div className="flex items-start gap-2 min-w-0">
            <AvatarTile icon="lucide:id-card" iconSize={16} size={30} className="rounded-lg" />
            <div className="flex flex-col gap-0.5 flex-1 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <p className="text-sm font-bold truncate flex-1 min-w-0 text-(--t-text-bright)">
                  {rename.editor ?? identityName}
                </p>
                {linkedKey ? (
                  <span className="shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] bg-(--t-bg-input) text-(--t-text-dim) border border-(--t-border)">
                    <Icon icon="lucide:key-round" width={10} />
                    {linkedKey.name ?? t("common.entity.key")}
                  </span>
                ) : (
                  <span className="shrink-0 px-1.5 py-0.5 rounded-md text-[11px] bg-(--t-bg-input) text-(--t-text-dim) border border-(--t-border)">
                    {t("keychain.cards.passwordBadge")}
                  </span>
                )}
                <PreviewHint type="identity" id={identity.id} layout="grid" />
                {!isSynced && (
                  <span title={t("common.objectSync.notSynced")} className="shrink-0 text-(--t-text-dim) flex items-center">
                    <Icon icon="lucide:cloud-off" width={14} />
                  </span>
                )}
              </div>
              <p className="text-xs truncate text-(--t-text-muted)">
                {identity.name
                  ? `${identity.username} · ${t("keychain.cards.addedOn", { date: formattedDate })}`
                  : t("keychain.cards.addedOn", { date: formattedDate })}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 -mt-0.5">
            <div className="flex items-center gap-1 min-w-0 overflow-hidden">
              {identity.tags.slice(0, 3).map((tag) => (
                <TagBadge key={tag} tag={tag} className="rounded-md shrink-0 py-0 text-[10px]" />
              ))}
              {identity.tags.length > 3 && (
                <span className="text-[10px] text-(--t-text-dim) shrink-0">+{identity.tags.length - 3}</span>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {canEdit && <CardActionButton icon="lucide:pencil" title={t("common.action.edit")} reveal={false} onClick={() => onEdit(identity)} />}
              <CardMenuButton />
            </div>
          </div>
        </div>
      )}
    </BaseCard>
  );
}

const IdentityCard = withGhost(IdentityCardBody, (p) => ({
  type: "identity", id: p.identity.id, icon: "lucide:id-card", name: p.identity.name || p.identity.username, layout: p.layoutMode,
}));

export function IdentitySection({
  identities, keys, showDraft, editingId, selectedIdSet, focusedId, dimmedIds, layoutMode,
  vaultOptions, label,
  onAdd, onEdit, onDelete, onSelect,
  onMoveToVault, onCopyToVault,
  bulkContextMenuItems, onPointerDown,
}: {
  identities: Identity[];
  keys: SshKey[];
  showDraft: boolean;
  editingId: string | null;
  selectedIdSet: Set<string>;
  focusedId?: string | null;
  /** Ids sitting in a pending cut, rendered dimmed. */
  dimmedIds?: Set<string>;
  layoutMode: LayoutMode;
  vaultOptions?: VaultOption[];
  label?: string;
  onAdd?: () => void;
  onEdit: (i: Identity) => void;
  onDelete: (id: string) => void;
  onSelect: (id: string, e: React.MouseEvent<HTMLDivElement>) => void;
  onMoveToVault?: (identity: Identity, vaultId: string) => void;
  onCopyToVault?: (identity: Identity, vaultId: string) => void;
  bulkContextMenuItems?: ContextMenuItem[];
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>, id: string) => void;
}) {
  const { t } = useTranslation();
  // usePermissions called ONCE at section level, not per card
  const can = usePermissions();

  const linkedKeyMap = useMemo(() => {
    const map: Record<string, SshKey> = {};
    for (const k of keys) map[k.id] = k;
    return map;
  }, [keys]);

  const otherVaultsMap = useMemo(() => {
    const map: Record<string, VaultOption[]> = {};
    const opts = vaultOptions ?? [];
    for (const i of identities) {
      const vid = i.vault_id ?? "personal";
      if (!map[vid]) map[vid] = opts.filter((v) => v.id !== vid);
    }
    return map;
  }, [vaultOptions, identities]);

  if (identities.length === 0 && !showDraft) {
    return (
      <EmptyState
        size="section"
        icon="lucide:users"
        title={t("keychain.cards.identitySection.emptyTitle")}
        body={t("keychain.cards.identitySection.emptyDescription")}
        action={onAdd && { label: t("keychain.cards.identitySection.addButton"), onClick: onAdd }}
      />
    );
  }

  return (
    <div>
      <SectionHeader label={label ?? t("keychain.cards.identitiesLabel")} count={identities.length} />
      <div {...cardGridProps(layoutMode, "card")}>
        {showDraft && <DraftCard icon="lucide:id-card" label={t("keychain.toolbar.newIdentity")} />}
        {identities.map((i) => {
          const vaultId = i.vault_id ?? "personal";
          const canEdit = can("EDIT_IDENTITIES", vaultId, i.id);
          return (
            <IdentityCard
              key={i.id}
              identity={i}
              linkedKey={linkedKeyMap[i.key_id ?? ""]}
              canEdit={canEdit}
              vaults={otherVaultsMap[vaultId] ?? []}
              isEditing={editingId === i.id}
              isSelected={selectedIdSet.has(i.id)}
              isFocused={focusedId === i.id}
              dimmed={dimmedIds?.has(i.id)}
              layoutMode={layoutMode}
              onEdit={onEdit}
              onDelete={onDelete}
              onSelect={onSelect}
              onMoveToVault={onMoveToVault}
              onCopyToVault={onCopyToVault}
              bulkContextMenuItems={bulkContextMenuItems}
              onSectionPointerDown={onPointerDown}
            />
          );
        })}
      </div>
    </div>
  );
}
