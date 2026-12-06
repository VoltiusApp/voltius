import { useEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useTeamStore } from "@/stores/teamStore";
import type { TeamRole } from "@/stores/teamStore";
import { ColorSwatches } from "@/components/shared/ColorSwatches";
import { type Permission, PERM_BITS, usePermissions } from "@/hooks/usePermission";
import { whenWritable } from "@/services/previewGuard";
import { useGreyedUnless } from "@/hooks/useGreyedUnless";
import { PERMISSION_GROUPS, type PermissionGroupKey } from "@/services/permissions";
import { permissionLabel, roleLabel } from "@/components/members/roleChips";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { BusinessLockCard } from "@/components/shared/BusinessLockBanner";
import { useBusinessLock } from "@/hooks/useBusinessLock";
import { useViewAsEntry } from "@/components/preview/useViewAsEntry";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { isMobileShell } from "@/utils/platform";

// ─── Permission metadata ──────────────────────────────────────────────────────

// Maps the canonical group keys onto this screen's own (already-translated) i18n names.
const GROUP_LABEL_KEY: Record<PermissionGroupKey, string> = {
  administration: "administration",
  secrets: "dataAccess",
  vaultContent: "connectionManagement",
  team: "teamAdministration",
  sessions: "terminalSessions",
};

// ─── Permission checkbox grid ─────────────────────────────────────────────────

function PermissionRow({
  perm,
  value,
  readOnly,
  onToggle,
  size,
}: {
  perm: Permission;
  value: number;
  readOnly: boolean;
  size: "sm" | "touch";
  onToggle: (bit: number) => void;
}) {
  const { t } = useTranslation();
  const bit = PERM_BITS[perm];
  const checked = (value & bit) !== 0;
  const tLabel = permissionLabel(t, perm);
  const tDesc = t(`settings.vaults.rolesPanel.perm.${perm}`);
  return (
    <label
      className={`flex items-center gap-3 px-3 py-2 rounded-lg transition-colors${size === "touch" ? " min-h-12" : ""}`}
      style={{
        background: checked ? "color-mix(in srgb, var(--t-accent) 8%, transparent)" : "transparent",
        cursor: readOnly ? "default" : "pointer",
      }}
      onMouseEnter={(e) => { if (!readOnly) (e.currentTarget as HTMLLabelElement).style.background = checked ? "color-mix(in srgb, var(--t-accent) 12%, transparent)" : "var(--t-bg-elevated)"; }}
      onMouseLeave={(e) => { if (!readOnly) (e.currentTarget as HTMLLabelElement).style.background = checked ? "color-mix(in srgb, var(--t-accent) 8%, transparent)" : "transparent"; }}
      onClick={() => { if (!readOnly) onToggle(bit); }}
    >
      <CheckboxBox checked={checked} />
      <div className="flex-1 min-w-0">
        <span className="text-sm font-medium" style={{ color: "var(--t-text-primary)" }}>{tLabel}</span>
        <span className="text-xs ml-2" style={{ color: "var(--t-text-dim)" }}>{tDesc}</span>
      </div>
    </label>
  );
}

export function PermissionGrid({
  value,
  onChange,
  readOnly = false,
  size = "sm",
}: {
  value: number;
  onChange?: (v: number) => void;
  readOnly?: boolean;
  size?: "sm" | "touch";
}) {
  const { t } = useTranslation();
  const toggle = (bit: number) => {
    if (readOnly || !onChange) return;
    onChange(value ^ bit);
  };

  return (
    <div className="space-y-4">
      {PERMISSION_GROUPS.map((group) => (
        <div key={group.key}>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-1 px-3" style={{ color: "var(--t-text-dim)" }}>
            {t(`settings.vaults.rolesPanel.permGroup.${GROUP_LABEL_KEY[group.key]}`)}
          </p>
          <div className="grid grid-cols-1 gap-0.5">
            {group.permissions.filter((p) => p in PERM_BITS && p !== "CREATE_CUSTOM_ROLES").map((perm) => (
              <PermissionRow key={perm} perm={perm} value={value} readOnly={readOnly} onToggle={toggle} size={size} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Role modal (create / edit) ───────────────────────────────────────────────

export function RoleModal({
  teamId,
  role,
  onClose,
}: {
  teamId: string;
  role: TeamRole | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { createRole, updateRole } = useTeamStore();
  const [name, setName] = useState(role?.name ?? "");
  const [permissions, setPermissions] = useState(role?.permissions ?? PERM_BITS.VIEW);
  const [color, setColor] = useState<string>(role?.color ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async () => {
    if (!name.trim()) { setError(t("settings.vaults.rolesPanel.errorNameRequired")); return; }
    setSaving(true); setError("");
    const colorValue = color.trim() || undefined;
    try {
      if (role) {
        await updateRole(teamId, role.id, { name: name.trim(), permissions, color: colorValue });
      } else {
        await createRole(teamId, name.trim(), permissions, colorValue);
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("settings.vaults.rolesPanel.errorFailedToSave"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-200 flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.6)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="flex flex-col rounded-2xl overflow-hidden"
        style={{
          width: "min(32rem, 94vw)",
          maxHeight: "min(44rem, 90vh)",
          background: "var(--t-bg-base)",
          border: "1px solid var(--t-border)",
          boxShadow: "var(--t-elev-3)",
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-b-(--t-border) shrink-0">
          <span className="text-sm font-semibold" style={{ color: "var(--t-text-bright)" }}>
            {role ? t("settings.vaults.rolesPanel.editRole") : t("settings.vaults.rolesPanel.newRole")}
          </span>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg transition-colors"
            style={{ color: "var(--t-text-muted)" }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-bright)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-muted)"; }}
          >
            <Icon icon="lucide:x" width={15} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Name */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-widest mb-2" style={{ color: "var(--t-text-dim)" }}>
              {t("settings.vaults.rolesPanel.roleName")}
            </label>
            <input
              autoFocus
              type="text"
              placeholder={t("settings.vaults.rolesPanel.roleNamePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void handleSave(); }}
              className="form-input w-full px-3 py-2 rounded-lg text-sm outline-hidden"
              style={{ background: "var(--t-bg-input)", border: "1px solid var(--t-border)", color: "var(--t-text-primary)" }}
            />
          </div>

          {/* Color */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-widest mb-2" style={{ color: "var(--t-text-dim)" }}>
              {t("settings.vaults.rolesPanel.colorLabel")}
            </label>
            <ColorSwatches value={color} onChange={setColor} clearLabel={t("settings.vaults.rolesPanel.clearColor")} />
            {color && (
              <div className="mt-2 flex items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full" style={{ color, background: `${color}1a` }}>
                  {name || t("settings.vaults.rolesPanel.preview")}
                </span>
                <span className="text-xs" style={{ color: "var(--t-text-dim)" }}>{color}</span>
              </div>
            )}
          </div>

          {/* Permissions */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-widest mb-2" style={{ color: "var(--t-text-dim)" }}>
              {t("settings.vaults.rolesPanel.permissionsLabel")}
            </label>
            <p className="text-xs text-(--t-text-dim) px-3 mb-2">{t("settings.vaults.rolesPanel.objectOverrideNote")}</p>
            <PermissionGrid value={permissions} onChange={setPermissions} />
          </div>

          {error && <p className="text-xs px-1" style={{ color: "var(--t-status-error)" }}>{error}</p>}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-t-(--t-border) shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-sm"
            style={{ background: "var(--t-bg-elevated)", color: "var(--t-text-muted)" }}
          >
            {t("settings.shared.cancel")}
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={saving || !name.trim()}
            className="px-4 py-2 rounded-lg text-sm font-medium text-white inline-flex items-center gap-2"
            style={{ background: "var(--t-accent)", opacity: saving || !name.trim() ? 0.7 : 1 }}
          >
            {saving && <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />}
            {role ? t("settings.vaults.rolesPanel.saveChanges") : t("settings.vaults.rolesPanel.createRole")}
          </button>
        </div>
      </div>
    </div>
  );
}

const ROLE_NAME_BUTTON = "flex items-center gap-3 flex-1 min-w-0 text-left";
const ROLE_NAME = "flex-1 min-w-0 truncate text-sm font-medium";

function PreviewAsRoleButton({ teamId, roleId, compact = false }: { teamId: string; roleId: string; compact?: boolean }) {
  const { t } = useTranslation();
  const entry = useViewAsEntry(teamId, { type: "role", role_id: roleId });
  const label = t("members.viewAs.previewAsRole");
  const mobile = isMobileShell();
  const action = mobile ? greyedTapProps(entry.reasonText, entry.enter) : entry.button;
  return (
    <button
      type="button"
      {...action}
      title={action.title ?? (compact ? label : undefined)}
      aria-label={compact ? label : undefined}
      className={`flex items-center justify-center gap-1.5 rounded-lg text-xs transition-colors text-(--t-text-dim) hover:text-(--t-text-primary) disabled:opacity-40 aria-disabled:opacity-40 ${compact ? "shrink-0 p-1.5" : "mb-2 px-2 py-1"} ${mobile ? "min-h-12 min-w-12" : ""}`}
    >
      <Icon icon="lucide:scan-eye" width={compact ? 13 : 12} />
      {!compact && label}
    </button>
  );
}

// ─── Built-in role card (read-only) ──────────────────────────────────────────

function BuiltinRoleCard({ teamId, roleId, name, permissions }: { teamId: string; roleId: string; name: string; permissions: number }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  return (
    <div
      className="rounded-xl overflow-hidden"
      style={{ border: "1px solid var(--t-border)" }}
    >
      <div className="flex items-center gap-3 px-4 py-3" style={{ background: "var(--t-bg-elevated)" }}>
        <button className={ROLE_NAME_BUTTON} onClick={() => setExpanded((v) => !v)}>
          <Icon icon="lucide:lock" width={13} className="shrink-0" style={{ color: "var(--t-text-dim)" }} />
          <span className={ROLE_NAME} style={{ color: "var(--t-text-primary)" }}>{roleLabel(t, name)}</span>
          <span className="shrink-0 whitespace-nowrap text-[10px] px-2 py-0.5 rounded-sm" style={{ background: "var(--t-bg-card)", color: "var(--t-text-dim)" }}>{t("settings.vaults.rolesPanel.builtinBadge")}</span>
        </button>
        <PreviewAsRoleButton teamId={teamId} roleId={roleId} compact />
        <button onClick={() => setExpanded((v) => !v)}>
          <Icon icon={expanded ? "lucide:chevron-up" : "lucide:chevron-down"} width={13} style={{ color: "var(--t-text-dim)" }} />
        </button>
      </div>
      {expanded && (
        <div className="px-4 py-3 border-t border-t-(--t-border)">
          <PreviewAsRoleButton teamId={teamId} roleId={roleId} />
          <PermissionGrid value={permissions} readOnly />
        </div>
      )}
    </div>
  );
}

// ─── Custom role card ─────────────────────────────────────────────────────────

function RoleCard({
  teamId,
  role,
  canEdit,
  canDelete,
  editLocked,
  dragHandleProps,
  isDragOver,
}: {
  teamId: string;
  role: TeamRole;
  canEdit: boolean;
  canDelete: boolean;
  editLocked: boolean;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
  isDragOver?: boolean;
}) {
  const { t } = useTranslation();
  const { deleteRole } = useTeamStore();
  const greyedUnless = useGreyedUnless();
  const [expanded, setExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [editing, setEditing] = useState(false);

  const handleDelete = whenWritable(async () => {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setDeleting(true); setDeleteError("");
    try {
      await deleteRole(teamId, role.id);
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : t("settings.vaults.rolesPanel.failedToDelete"));
      setDeleting(false);
      setConfirmDelete(false);
    }
  });

  return (
    <>
      {editing && (
        <RoleModal teamId={teamId} role={role} onClose={() => setEditing(false)} />
      )}
      <div
        className="rounded-xl overflow-hidden transition-all"
        style={{
          border: `1px solid ${isDragOver ? "var(--t-accent)" : "var(--t-border)"}`,
          boxShadow: isDragOver ? "0 0 0 2px color-mix(in srgb, var(--t-accent) 30%, transparent)" : undefined,
        }}
      >
        <div className="flex items-center gap-3 px-4 py-3" style={{ background: "var(--t-bg-card)" }}>
          {canEdit && dragHandleProps && (
            <div
              {...dragHandleProps}
              className="cursor-grab active:cursor-grabbing shrink-0 opacity-30 hover:opacity-70 transition-opacity touch-none"
              title={t("settings.vaults.rolesPanel.dragToReorder")}
            >
              <Icon icon="lucide:grip-vertical" width={13} style={{ color: "var(--t-text-dim)" }} />
            </div>
          )}
          <button
            className={ROLE_NAME_BUTTON}
            onClick={() => setExpanded((v) => !v)}
          >
            <Icon icon="lucide:shield" width={13} className="shrink-0" style={{ color: "var(--t-accent)" }} />
            <span className={ROLE_NAME} style={{ color: "var(--t-text-primary)" }}>{role.name}</span>
          </button>
          <PreviewAsRoleButton teamId={teamId} roleId={role.id} compact />
          {!editLocked && (
            <button
              onClick={whenWritable(() => setEditing(true))}
              {...greyedUnless(canEdit)}
              className="p-1.5 rounded-lg transition-colors"
              style={{ color: "var(--t-text-dim)" }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-primary)"; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-dim)"; }}
              title={greyedUnless(canEdit).title ?? t("settings.vaults.rolesPanel.editRole")}
            >
              <Icon icon="lucide:pencil" width={13} />
            </button>
          )}
          <button
            onClick={() => void handleDelete()}
            disabled={deleting || greyedUnless(canDelete).disabled}
            className="p-1.5 rounded-lg transition-colors"
            style={{ color: confirmDelete ? "var(--t-status-error)" : "var(--t-text-dim)" }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-status-error)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = confirmDelete ? "var(--t-status-error)" : "var(--t-text-dim)"; }}
            onBlur={() => setConfirmDelete(false)}
            title={greyedUnless(canDelete).title ?? (confirmDelete ? t("settings.vaults.rolesPanel.clickToConfirm") : t("settings.vaults.rolesPanel.deleteRoleTitle"))}
          >
            {deleting
              ? <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />
              : <Icon icon={confirmDelete ? "lucide:triangle-alert" : "lucide:trash-2"} width={13} />
            }
          </button>
          <button onClick={() => setExpanded((v) => !v)}>
            <Icon icon={expanded ? "lucide:chevron-up" : "lucide:chevron-down"} width={13} style={{ color: "var(--t-text-dim)" }} />
          </button>
        </div>
        {deleteError && (
          <p className="px-4 pb-2 text-xs" style={{ color: "var(--t-status-error)" }}>{deleteError}</p>
        )}
        {expanded && (
          <div className="px-4 py-3 border-t border-t-(--t-border)">
            <PreviewAsRoleButton teamId={teamId} roleId={role.id} />
            <PermissionGrid value={role.permissions} readOnly />
          </div>
        )}
      </div>
    </>
  );
}

// ─── Team roles panel ─────────────────────────────────────────────────────────

export function TeamRolesPanel({ teamId }: { teamId: string }) {
  const { t } = useTranslation();
  const { rolesByTeam, loadRoles, loadMembers, updateRole } = useTeamStore();
  const can = usePermissions();
  const { locked } = useBusinessLock(teamId);
  const [creating, setCreating] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);
  const [localOrder, setLocalOrder] = useState<string[] | null>(null);
  const dragCounter = useRef(0);

  const roles = rolesByTeam[teamId] ?? [];
  const canEdit = can("MANAGE_ROLES", teamId);
  const greyedUnless = useGreyedUnless();

  const editable = canEdit && !locked;

  const builtinRoles = roles.filter((r) => r.is_builtin).sort((a, b) => a.position - b.position);
  const rawCustomRoles = roles.filter((r) => !r.is_builtin).sort((a, b) => a.position - b.position);
  const customRoles = localOrder
    ? localOrder.map((id) => rawCustomRoles.find((r) => r.id === id)).filter(Boolean) as typeof rawCustomRoles
    : rawCustomRoles;

  const handleDragStart = whenWritable((idx: number) => {
    setDragIdx(idx);
    setDropIdx(idx);
    setLocalOrder(customRoles.map((r) => r.id));
  });

  function handleDragOver(e: React.DragEvent, idx: number) {
    e.preventDefault();
    setDropIdx(idx);
  }

  function handleDrop(toIdx: number) {
    if (dragIdx === null || dragIdx === toIdx) { endDrag(); return; }
    const reordered = [...customRoles];
    const [moved] = reordered.splice(dragIdx, 1);
    reordered.splice(toIdx, 0, moved);
    setLocalOrder(reordered.map((r) => r.id));
    reordered.forEach((r, i) => {
      const newPos = (i + 1) * 100;
      if (r.position !== newPos) {
        updateRole(teamId, r.id, { position: newPos }).catch(() => {});
      }
    });
    endDrag();
  }

  function endDrag() {
    setDragIdx(null);
    setDropIdx(null);
    dragCounter.current = 0;
  }

  useEffect(() => { loadRoles(teamId).catch(() => {}); }, [teamId, loadRoles]);
  useEffect(() => { loadMembers(teamId).catch(() => {}); }, [teamId, loadMembers]);

  return (
    <div className="space-y-6">
      {creating && (
        <RoleModal teamId={teamId} role={null} onClose={() => setCreating(false)} />
      )}

      {/* Built-in roles */}
      <div>
        <h4 className="text-[10px] font-bold uppercase tracking-widest mb-3" style={{ color: "var(--t-text-dim)" }}>
          {t("settings.vaults.rolesPanel.builtinRoles")}
        </h4>
        <div className="space-y-2">
          {builtinRoles.map((role) => (
            <BuiltinRoleCard key={role.id} teamId={teamId} roleId={role.id} name={role.name} permissions={role.permissions} />
          ))}
        </div>
      </div>

      {/* Custom roles */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h4 className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "var(--t-text-dim)" }}>
            {t("settings.vaults.rolesPanel.customRoles")}
          </h4>
          {!locked && (
            <button
              onClick={whenWritable(() => setCreating(true))}
              {...greyedUnless(canEdit)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs transition-colors"
              style={{ color: "var(--t-accent)", border: "1px solid var(--t-accent)", background: "transparent" }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "color-mix(in srgb, var(--t-accent) 10%, transparent)"; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
            >
              <Icon icon="lucide:plus" width={11} />
              {t("settings.vaults.rolesPanel.newRoleBtn")}
            </button>
          )}
        </div>

        {locked && <BusinessLockCard teamId={teamId} body={t("shared.businessLock.rolesBody")} />}
        {!locked && customRoles.length === 0 && (
          <div
            className="rounded-xl p-4 text-center"
            style={{ border: "1px dashed var(--t-border)" }}
          >
            <Icon icon="lucide:shield-off" width={22} className="mx-auto mb-2" style={{ color: "var(--t-text-dim)" }} />
            <p className="text-xs" style={{ color: "var(--t-text-dim)" }}>
              {canEdit ? t("settings.vaults.rolesPanel.noCustomRolesCanEdit") : t("settings.vaults.rolesPanel.noCustomRoles")}
            </p>
          </div>
        )}
        {customRoles.length > 0 && (
          <div className="space-y-2">
            {customRoles.map((role, idx) => (
              <RoleCard
                key={role.id}
                teamId={teamId}
                role={role}
                canEdit={canEdit}
                editLocked={locked}
                canDelete={canEdit}
                isDragOver={dropIdx === idx && dragIdx !== null && dragIdx !== idx}
                dragHandleProps={editable ? {
                  draggable: true,
                  onDragStart: (e) => { e.stopPropagation(); handleDragStart(idx); },
                  onDragOver: (e) => handleDragOver(e, idx),
                  onDrop: (e) => { e.preventDefault(); handleDrop(idx); },
                  onDragEnd: endDrag,
                } : undefined}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
