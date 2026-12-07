import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { AdaptiveDialog, DialogActions, DialogButton } from "@/components/shared/AdaptiveDialog";
import { PluginPermissionList } from "@/components/settings/sections/PluginPermissionList";

interface Props {
  mode: "install" | "update";
  pluginName: string;
  /** All permissions the plugin will hold after this action. */
  permissions: string[];
  /** For updates: permissions newly requested by this version (subset of `permissions`). */
  addedPermissions?: string[];
  notes?: string[];
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Review dialog shown before executing a plugin's code:
 *  - install: discloses ALL declared permissions; gated/danger perms are shown in a
 *    distinct, warning-styled block with plain-language descriptions.
 *  - update: a non-skippable gate shown when a version requests NEW permissions.
 */
export function PluginPermissionModal({
  mode,
  pluginName,
  permissions,
  addedPermissions = [],
  notes = [],
  onConfirm,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  const isUpdate = mode === "update";

  return (
    <AdaptiveDialog
      onClose={onCancel}
      onEnter={onConfirm}
      title={isUpdate
        ? t("settings.plugins.permissionModal.updateTitle", { name: pluginName })
        : t("settings.plugins.permissionModal.installTitle", { name: pluginName })}
      icon="lucide:shield-check"
      className="p-6 flex flex-col gap-4 min-w-[min(21.333rem,calc(100vw-2rem))] max-w-[min(26.667rem,calc(100vw-2rem))] max-h-[90dvh] overflow-y-auto"
      footer={
        <DialogActions>
          <DialogButton tone="secondary" onClick={onCancel}>{t("common.action.cancel")}</DialogButton>
          <DialogButton tone="primary" onClick={onConfirm}>
            {isUpdate
              ? t("settings.plugins.permissionModal.updateConfirm")
              : t("settings.plugins.permissionModal.installConfirm")}
          </DialogButton>
        </DialogActions>
      }
    >
      {notes.length > 0 && (
        <div className="flex gap-2 rounded-lg border border-(--t-border) px-3 py-2 text-xs text-(--t-text-dim)">
          <Icon icon="lucide:file-archive" width={14} className="shrink-0 mt-px" />
          <div className="flex flex-col gap-1">
            {notes.map((note) => <p key={note}>{note}</p>)}
          </div>
        </div>
      )}

      <p className="text-sm text-(--t-text-secondary)">
        {isUpdate
          ? t("settings.plugins.permissionModal.updateBody")
          : t("settings.plugins.permissionModal.installBody")}
      </p>

      <PluginPermissionList
        permissions={permissions}
        addedPermissions={addedPermissions}
        showNewHeading={isUpdate}
      />
    </AdaptiveDialog>
  );
}
