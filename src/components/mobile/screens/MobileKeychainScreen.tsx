import { whenWritable } from "@/services/previewGuard";
import { useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import MobilePanelHeader from "../panels/MobilePanelHeader";
import MobileFilterBar from "../MobileFilterBar";
import KeychainItemActionsSheet from "../sheets/KeychainItemActionsSheet";
import AddChoiceSheet from "../sheets/AddChoiceSheet";
import FolderFormSheet, { type FolderEdit } from "../sheets/FolderFormSheet";
import FolderActionsSheet from "../sheets/FolderActionsSheet";
import MobileFolderBreadcrumb from "../folders/MobileFolderBreadcrumb";
import MobileFolderRow from "../folders/MobileFolderRow";
import { GhostOr } from "@/components/preview/GhostCard";
import { PreviewSubtitle } from "@/components/preview/PreviewHint";
import FolderBackTrap from "../folders/FolderBackTrap";
import { SectionHeader } from "@/components/shared/SectionHeader";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { useAllKeys } from "@/hooks/useAllKeys";
import { useAllIdentities } from "@/hooks/useAllIdentities";
import { useAllFolders } from "@/hooks/useAllFolders";
import { useKeyInUseNote } from "@/hooks/useKeyInUseNote";
import { useFolderStore } from "@/stores/folderStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useMobileFolderScope } from "../folders/useMobileFolderScope";
import { scopeItems } from "../folders/mobileFolderCore";
import { folderItemCounter, itemsInFolderSubtree } from "@/utils/folderTree";
import type { SshKey, Identity, Folder } from "@/types";
import { compareStrings, formatDate } from "@/utils/localeFormat";
import { useSearchMatcher } from "@/utils/search";
import { TeamVaultNotes } from "@/components/shared/VaultUnavailableNote";
import { CertificateBadge } from "@/components/keychain/CertificateBadge";

const KEY_ICON = "lucide:key-round";
const IDENTITY_ICON = "lucide:user";

type Sheet = { kind: "key"; item: SshKey } | { kind: "identity"; item: Identity } | null;

function TagChips({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="flex items-center gap-1 flex-wrap">
      {tags.slice(0, 3).map((t) => (
        <span key={t} className="px-1.5 py-0.5 rounded text-3xs text-(--t-text-dim)" style={{ background: "var(--t-bg-card)" }}>{t}</span>
      ))}
    </span>
  );
}

export default function MobileKeychainScreen() {
  const { t } = useTranslation();
  const allFolders = useAllFolders();
  const { inScope, can, nav, axisRef, openPath, folders: kcFolders, folderIds: kcFolderIds, targetVaultId, canCreateFolder, canEditFolder } = useMobileFolderScope(allFolders, "keychain");
  const allKeys = useAllKeys();
  const allIdentities = useAllIdentities();
  const keyInUseNote = useKeyInUseNote();
  const keys = useMemo(() => allKeys.filter(inScope), [allKeys, inScope]);
  const identities = useMemo(() => allIdentities.filter(inScope), [allIdentities, inScope]);
  const push = useMobileNavStore((s) => s.push);
  const saveFolder = useFolderStore((s) => s.saveFolder);
  const updateFolder = useFolderStore((s) => s.updateFolder);
  const deleteFolder = useFolderStore((s) => s.deleteFolder);

  const [search, setSearch] = useState("");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [addFolderOpen, setAddFolderOpen] = useState(false);
  const [folderSheet, setFolderSheet] = useState<Folder | null>(null);

  const subFolders = nav.visibleFolders;

  const q = search.trim();
  const match = useSearchMatcher(q);

  const scopedKeys = useMemo(
    () => scopeItems(keys, nav.activeFolderId, kcFolderIds)
      .filter((k) => match(k.name, k.key_type, ...k.tags))
      .sort((a, b) => compareStrings(a.name ?? "", b.name ?? "")),
    [keys, nav.activeFolderId, kcFolderIds, match],
  );
  const scopedIdentities = useMemo(
    () => scopeItems(identities, nav.activeFolderId, kcFolderIds)
      .filter((i) => match(i.name, i.username, ...i.tags))
      .sort((a, b) => compareStrings(a.name ?? a.username, b.name ?? b.username)),
    [identities, nav.activeFolderId, kcFolderIds, match],
  );

  const isEmpty = subFolders.length === 0 && scopedKeys.length === 0 && scopedIdentities.length === 0;
  const folderCount = useMemo(() => folderItemCounter([...keys, ...identities], kcFolders), [keys, identities, kcFolders]);

  const canCreateKey = can("EDIT_KEYS", targetVaultId);
  const canCreateIdentity = can("EDIT_IDENTITIES", targetVaultId);
  const createFolder = (edit: FolderEdit) =>
    void saveFolder({ ...edit, object_type: "keychain", parent_folder_id: nav.activeFolderId ?? undefined, vault_id: targetVaultId });

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)">
      {openPath.map((f) => <FolderBackTrap key={f.id} onBack={nav.navigateUp} />)}
      <MobilePanelHeader
        title={t("mobile.morePages.keychain")}
        right={canCreateKey || canCreateIdentity || canCreateFolder ? (
          <button data-keychain-add onClick={whenWritable(() => setAddMenuOpen(true))} className="vt-icon-btn text-(--t-text-primary)">
            <Icon icon="lucide:plus" width={20} />
          </button>
        ) : undefined}
      />
      <MobileFilterBar value={search} onChange={setSearch} placeholder={t("mobile.keychainScreen.filterPlaceholder")} />
      <MobileFolderBreadcrumb path={nav.folderPath} onNavigate={(i) => (i < 0 ? nav.navigateToRoot() : nav.navigateTo(i))} />

      <div ref={axisRef} data-mobile-folder-level className="flex-1 overflow-y-auto pb-4">
        <TeamVaultNotes className="mx-4 mt-3" />
        {!search && subFolders.length > 0 && (
          <div className="px-2 pt-1">
            {subFolders.map((f) => (
              <MobileFolderRow key={f.id} folder={f} count={folderCount(f.id)} onOpen={() => nav.navigateInto(f)} onActions={canEditFolder(f) ? () => setFolderSheet(f) : undefined} />
            ))}
          </div>
        )}

        {scopedKeys.length > 0 && (
          <div className="px-2">
            <SectionHeader compact className="px-3 pt-4 pb-1" label={t("mobile.keychainScreen.sshKeysHeader")} count={scopedKeys.length} />
            {scopedKeys.map((k) => {
              const name = k.name ?? t("mobile.sheets.keychainActions.unnamedKey");
              return (
              <GhostOr key={k.id} type="key" id={k.id} icon={KEY_ICON} name={name} layout="row">
              <button data-keychain-key className="w-full flex items-center gap-3 px-2 py-3 rounded-xl text-left active:bg-(--t-bg-card)" onClick={() => setSheet({ kind: "key", item: k })}>
                <AvatarTile icon={KEY_ICON} className="w-9 h-9 rounded-lg" iconSize={18} />
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm font-medium text-(--t-text-primary) truncate">{name}</span>
                    <CertificateBadge certificate={k.certificate} />
                  </span>
                  <PreviewSubtitle type="key" id={k.id}>
                    <span className="text-2xs text-(--t-text-dim) truncate">{k.key_type ? `${k.key_type} · ` : ""}{t("mobile.keychainScreen.addedOn", { date: formatDate(k.created_at) })}</span>
                  </PreviewSubtitle>
                  <TagChips tags={k.tags} />
                </span>
              </button>
              </GhostOr>
              );
            })}
          </div>
        )}

        {scopedIdentities.length > 0 && (
          <div className="px-2">
            <SectionHeader compact className="px-3 pt-4 pb-1" label={t("mobile.keychainScreen.identitiesHeader")} count={scopedIdentities.length} />
            {scopedIdentities.map((i) => {
              const name = i.name ?? i.username;
              return (
              <GhostOr key={i.id} type="identity" id={i.id} icon={IDENTITY_ICON} name={name} layout="row">
              <button data-keychain-identity className="w-full flex items-center gap-3 px-2 py-3 rounded-xl text-left active:bg-(--t-bg-card)" onClick={() => setSheet({ kind: "identity", item: i })}>
                <AvatarTile icon={IDENTITY_ICON} className="w-9 h-9 rounded-lg" iconSize={18} />
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-(--t-text-primary) truncate">{name}</span>
                  <PreviewSubtitle type="identity" id={i.id}>
                    {i.name && <span className="text-2xs text-(--t-text-dim) truncate">{i.username}</span>}
                  </PreviewSubtitle>
                  <TagChips tags={i.tags} />
                </span>
              </button>
              </GhostOr>
              );
            })}
          </div>
        )}

        {isEmpty && (
          <div className="flex flex-col items-center justify-center text-center px-8 pt-20 gap-1">
            <Icon icon="lucide:key-round" width={28} className="text-(--t-text-dim)" />
            <span className="text-sm text-(--t-text-dim)">{q ? t("mobile.keychainScreen.noSearchMatches") : t("mobile.keychainScreen.empty")}</span>
          </div>
        )}
      </div>

      {sheet && (sheet.kind === "key"
        ? <KeychainItemActionsSheet kind="key" item={sheet.item} onClose={() => setSheet(null)} />
        : <KeychainItemActionsSheet kind="identity" item={sheet.item} onClose={() => setSheet(null)} />)}

      {addMenuOpen && (
        <AddChoiceSheet
          items={[
            ...(canCreateKey ? [
              { slug: "generate-key", icon: "lucide:sparkles", label: t("mobile.keychainScreen.generateKey"), onTap: () => { setAddMenuOpen(false); push({ kind: "key-edit", mode: "generate" }); } },
              { slug: "import-key", icon: "lucide:import", label: t("mobile.keychainScreen.importKey"), onTap: () => { setAddMenuOpen(false); push({ kind: "key-edit", mode: "import" }); } },
            ] : []),
            ...(canCreateIdentity ? [
              { slug: "identity", icon: "lucide:user-plus", label: t("mobile.keychainScreen.newIdentity"), onTap: () => { setAddMenuOpen(false); push({ kind: "identity-edit" }); } },
            ] : []),
          ]}
          onNewFolder={canCreateFolder ? () => { setAddMenuOpen(false); setAddFolderOpen(true); } : undefined}
          onClose={() => setAddMenuOpen(false)}
        />
      )}
      {addFolderOpen && <FolderFormSheet title={t("mobile.snippets.newFolderTitle")} submitLabel={t("common.action.create")} onSubmit={createFolder} onClose={() => setAddFolderOpen(false)} />}
      {folderSheet && (
        <FolderActionsSheet
          folder={folderSheet}
          onSave={(edit) => void updateFolder(folderSheet.id, { ...edit, object_type: "keychain" })}
          onDelete={() => { nav.onFolderDeleted(folderSheet.id); void deleteFolder(folderSheet.id); }}
          onClose={() => setFolderSheet(null)}
          deleteNote={keyInUseNote(itemsInFolderSubtree([...allKeys, ...allIdentities], kcFolders, folderSheet.id).map((o) => o.id))}
        />
      )}
    </div>
  );
}
