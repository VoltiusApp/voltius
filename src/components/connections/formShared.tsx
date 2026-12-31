import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { Connection, HostCommandMode, NewObjectPlacement } from "@/types";
import { useConnectionStore } from "@/stores/connectionStore";
import { useHostCommandSettingsStore } from "@/stores/hostCommandSettingsStore";
import { preCommandMode as preCommandModeOf } from "@/services/hostCommand";
import { clearRememberedVars } from "@/stores/hostCommandVarsStore";
import { useRunnableSnippets } from "@/hooks/useAllSnippets";
import { resolveVaultIdForSave } from "@/hooks/useWritableVaultIds";
import type { HostFormSecrets } from "@/services/hostForm";
import {
  useVaultObjectFormShell,
  type VaultObjectFormShell,
} from "@/components/shared/vaultObjectForm";
import { FormSection } from "@/components/shared/Panel";
import { NotesFrame } from "@/components/notes/NotesChrome";
import type { NotesMode } from "@/components/notes/NotesEditor";
import { LazyNotesEditor as NotesEditor } from "@/components/notes/LazyNotesEditor";
import EncodingSelector from "./EncodingSelector";
import { HostCommandField } from "./HostCommandField";
import { LockMark } from "@/components/sshConfig/ManagedHost";
import { ListRowContext } from "@/components/shared/listRowContext";
import { useIsMobile } from "@/utils/platform";
import { ManagedNote, ManagedWhen } from "@/components/shared/ManagedNote";
import { FormSelect, type FormSelectOption } from "@/components/shared/FormSelect";
import { FormHint } from "@/components/shared/FormHint";

export interface ConnectionFormProps {
  initial?: Connection;
  placement?: NewObjectPlacement;
  onSubmit: (
    data: import("@/types").ConnectionFormData,
    secrets: HostFormSecrets,
  ) => void | Promise<void>;
  onClose: () => void;
  onDuplicate?: () => void;
  onConnect?: () => void;
  onDelete?: () => void;
  /** Other vaults available for move/copy (excludes the connection's current vault) */
  vaults?: import("@/types").VaultOption[];
  onMoveToVault?: (vaultId: string) => void;
  onCopyToVault?: (vaultId: string) => void;
  onIconChange?: (iconKey: string) => void;
}

export interface ConnectionFormHandle {
  flush: () => void;
  isDirty: () => boolean;
}

/** The connection forms' shell: the shared chrome bound to the connection store. */
export function useConnectionFormShell(initial?: Connection, placement?: NewObjectPlacement): VaultObjectFormShell {
  const pinConnection = useConnectionStore((s) => s.pinConnection);
  return useVaultObjectFormShell({ initial, placement, folderType: "connection", objectType: "connection", pin: pinConnection });
}

interface AdvancedDisclosureProps {
  open: boolean;
  onToggle: () => void;
  /** Show the dot that says the collapsed block holds non-default values. */
  hasValues: boolean;
  children: ReactNode;
}

/** The "Advanced" toggle plus the grid-rows collapse both forms animate with. */
export function AdvancedDisclosure({ open, onToggle, hasValues, children }: AdvancedDisclosureProps) {
  const { t } = useTranslation();
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        data-advanced-toggle={open ? "open" : "closed"}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-xs text-(--t-text-dim) hover:text-(--t-text-primary) transition-colors w-full pt-1"
      >
        <span>{t("connections.common.advanced")}</span>
        {!open && hasValues && <span className="ml-0.5 w-1.5 h-1.5 rounded-full bg-(--t-accent)" />}
        <Icon icon={open ? "lucide:chevron-up" : "lucide:chevron-down"} width={12} className="ml-auto" />
      </button>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out"
        style={{ gridTemplateRows: open ? "1fr" : "0fr", marginTop: open ? undefined : 0 }}
      >
        {/* data-collapsed: the mobile IME "next" order skips the hidden fields (formKeyboard.ts). */}
        <div className="overflow-hidden" data-collapsed={open ? undefined : ""}>
          <div className="space-y-3 mt-3">{children}</div>
        </div>
      </div>
    </>
  );
}

export interface HostCommandFieldsState {
  /** The host's vault as saved: the snippets it may run come from there. */
  vaultId: string;
  preCommand: string;
  postCommand: string;
  preSnippetId?: string;
  postSnippetId?: string;
  /** Whether the pre-command is the host's own or the shared one every inheriting host runs. */
  preCommandMode: HostCommandMode;
  askVarsEachTime: boolean;
  terminalEncoding: string;
  setPreCommand: (v: string) => void;
  setPostCommand: (v: string) => void;
  setPreSnippetId: (v: string | undefined) => void;
  setPostSnippetId: (v: string | undefined) => void;
  setPreCommandMode: (v: HostCommandMode) => void;
  setAskVarsEachTime: (v: boolean) => void;
  setTerminalEncoding: (v: string) => void;
}

/** One labelled row in a form's advanced block: icon, label, and a control
 * pushed to the right edge. */
export function SettingRow({
  icon,
  label,
  title,
  note,
  hint,
  locked = false,
  children,
}: {
  icon: string;
  label: string;
  title?: string;
  note?: ReactNode;
  hint?: ReactNode;
  /** An admin lock: the control is disabled and the managed note replaces `note`. */
  locked?: boolean;
  children: ReactNode;
}) {
  // Android (mobile edit screens): an M3 list row, its control trailing (ListRowContext)
  // and a tap on the label forwarded to it (rowTapControl, MobileEditScreen).
  const isMobile = useIsMobile();
  const rowContext = useMemo(() => (isMobile ? { label } : null), [isMobile, label]);
  const shownNote = locked ? <ManagedNote /> : note;
  const row = (
    <div data-setting-row={isMobile ? "" : undefined} data-form-setting-row className="flex items-center gap-1.5 text-xs text-(--t-text-dim) w-full py-1" title={title}>
      <Icon icon={icon} width={13} />
      <span>{label}</span>
      <ListRowContext.Provider value={rowContext}>
        <span className="ml-auto">
          <ManagedWhen locked={locked} note={false}>{children}</ManagedWhen>
        </span>
      </ListRowContext.Provider>
    </div>
  );
  if (!shownNote && !hint) return row;
  return (
    <div>
      {row}
      {shownNote && <div className="flex justify-end text-right pb-1">{shownNote}</div>}
      {hint && <FormHint className="pb-1">{hint}</FormHint>}
    </div>
  );
}

export function OverrideRow({ icon, label, locked, note, value, options, onChange }: {
  icon: string;
  label: string;
  locked: boolean;
  note?: ReactNode;
  value: string;
  options: FormSelectOption[];
  onChange: (value: string) => void;
}) {
  return (
    <SettingRow icon={icon} label={label} locked={locked} note={note}>
      <FormSelect className="w-36" value={locked ? "" : value} title={label} options={options} onChange={onChange} />
    </SettingRow>
  );
}

export function DrillInRow({ icon, label, count, value, onClick, locked, disabledReason }: { icon: string; label: string; count: number; value?: string; onClick: () => void; locked?: boolean; disabledReason?: string }) {
  const row = (
    <button
      type="button"
      onClick={onClick}
      disabled={locked || !!disabledReason}
      data-form-drill-row
      className={`flex items-center gap-1.5 text-xs text-(--t-text-dim) hover:text-(--t-text-primary) transition-colors w-full py-1 disabled:cursor-not-allowed${disabledReason ? " disabled:opacity-50" : ""}`}
    >
      <Icon icon={icon} width={13} className="shrink-0" />
      <span className="shrink-0 whitespace-nowrap">{label}{locked && <LockMark />}</span>
      {count > 0 && (
        <span className="shrink-0 ml-0.5 px-1.5 py-0.5 rounded-full bg-(--t-accent) text-(--t-bg-card) text-3xs font-bold leading-none">
          {count}
        </span>
      )}
      {value && <span className="ml-auto min-w-0 truncate">{value}</span>}
      <Icon icon="lucide:chevron-right" width={12} className={value ? "shrink-0" : "ml-auto"} />
    </button>
  );
  if (!disabledReason) return row;
  return (
    <div>
      {row}
      <FormHint>{disabledReason}</FormHint>
    </div>
  );
}

/** Rows that don't apply right now: shown greyed, with one line saying why. */
export function GreyedGroup({ reason, children }: { reason?: string; children: ReactNode }) {
  if (!reason) return <>{children}</>;
  return (
    <div>
      <fieldset disabled className="m-0 min-w-0 border-0 p-0 opacity-50">{children}</fieldset>
      <FormHint>{reason}</FormHint>
    </div>
  );
}

/** The pre/post command state both forms keep and submit. A vault change drops snippets left outside it. */
export function useHostCommandFields(
  initial: Connection | undefined,
  formVaultId: string,
  /** What a new host starts on: serial hosts opt in, everything else follows. */
  defaultPreCommandMode: HostCommandMode = "inherit",
): HostCommandFieldsState {
  const vaultId = resolveVaultIdForSave(formVaultId);
  const snippets = useRunnableSnippets();
  const [preCommand, setPreCommand] = useState(initial?.pre_command ?? "");
  const [postCommand, setPostCommand] = useState(initial?.post_command ?? "");
  const [preSnippetId, setPreSnippetId] = useState(initial?.pre_snippet_id);
  const [postSnippetId, setPostSnippetId] = useState(initial?.post_snippet_id);
  const [preCommandMode, setPreCommandMode] = useState<HostCommandMode>(() =>
    initial ? preCommandModeOf(initial) : defaultPreCommandMode);
  const [askVarsEachTime, setAskVarsEachTime] = useState(initial?.ask_vars_each_time ?? false);
  const [terminalEncoding, setTerminalEncoding] = useState(initial?.terminal_encoding ?? "");
  const prevVaultIdRef = useRef(vaultId);
  useEffect(() => {
    if (prevVaultIdRef.current === vaultId) return;
    prevVaultIdRef.current = vaultId;
    const outside = (id: string | undefined) =>
      !!id && snippets.some((s) => s.id === id && (s.vault_id ?? "personal") !== vaultId);
    if (outside(preSnippetId)) setPreSnippetId(undefined);
    if (outside(postSnippetId)) setPostSnippetId(undefined);
  }, [vaultId, snippets, preSnippetId, postSnippetId]);
  return {
    vaultId, preCommand, postCommand, preSnippetId, postSnippetId, preCommandMode, askVarsEachTime, terminalEncoding,
    setPreCommand, setPostCommand, setPreSnippetId, setPostSnippetId, setPreCommandMode, setAskVarsEachTime, setTerminalEncoding,
  };
}

/** True when the collapsed advanced block holds a host command or an encoding. */
export function hostCommandFieldsSet(f: HostCommandFieldsState): boolean {
  return !!(f.preCommand || f.postCommand || f.preSnippetId || f.postSnippetId || f.terminalEncoding);
}

export function SectionLabel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={`${className} text-3xs font-semibold uppercase tracking-wide text-(--t-text-dim)`.trim()}>{children}</p>;
}

export { FormHint };

interface HostCommandFieldsProps {
  connectionId?: string;
  fields: HostCommandFieldsState;
  markDirty: () => void;
}

/** Pre/post host commands, the ask-vars-each-time opt-in, and the encoding picker. */
export function HostCommandFields({ connectionId, fields, markDirty }: HostCommandFieldsProps) {
  const { t } = useTranslation();
  const globalPre = useHostCommandSettingsStore((s) => s.globalPreCommand);
  const inherit = fields.preCommandMode === "inherit";
  return (
    <>
      <SectionLabel className="pt-1">{t("connections.common.sessionCommands")}</SectionLabel>
      <SettingRow icon="lucide:terminal" label={t("connections.common.hostCommand.preScopeLabel")}>
        <div className="w-40">
          <FormSelect
            compact
            value={fields.preCommandMode}
            options={[
              { value: "inherit", label: t("connections.common.hostCommand.followGlobal") },
              { value: "custom", label: t("connections.common.hostCommand.custom") },
            ]}
            onChange={(v) => { markDirty(); fields.setPreCommandMode(v as HostCommandMode); }}
            ariaLabel={t("connections.common.hostCommand.preScopeLabel")}
          />
        </div>
      </SettingRow>
      {inherit ? (
        // Edited in Settings > Hosts: changing the shared command from one host's
        // form would silently apply it to every host that follows it.
        <HostCommandField
          slot="pre"
          text={globalPre}
          snippetId={undefined}
          onChangeText={() => {}}
          onChangeSnippetId={() => {}}
          snippetPicker={false}
          readOnly
        />
      ) : (
        <HostCommandField
          slot="pre"
          text={fields.preCommand}
          snippetId={fields.preSnippetId}
          onChangeText={(v) => { markDirty(); fields.setPreCommand(v); }}
          onChangeSnippetId={(v) => { markDirty(); fields.setPreSnippetId(v); }}
          vaultId={fields.vaultId}
          connectionId={connectionId}
        />
      )}
      {inherit && <FormHint>{t("connections.common.hostCommand.globalHint")}</FormHint>}
      <HostCommandField
        slot="post"
        text={fields.postCommand}
        snippetId={fields.postSnippetId}
        onChangeText={(v) => { markDirty(); fields.setPostCommand(v); }}
        onChangeSnippetId={(v) => { markDirty(); fields.setPostSnippetId(v); }}
        vaultId={fields.vaultId}
        connectionId={connectionId}
      />
      <FormHint>{t("connections.common.sessionCommandsHint")}</FormHint>
      {((!inherit && fields.preSnippetId) || fields.postSnippetId) && (
        <label className="flex items-center gap-2 text-xs text-(--t-text-dim)">
          <input
            type="checkbox"
            checked={fields.askVarsEachTime}
            onChange={(e) => {
              markDirty();
              fields.setAskVarsEachTime(e.target.checked);
              if (e.target.checked && connectionId) clearRememberedVars(connectionId);
            }}
          />
          {t("connections.common.hostCommand.askEachTime")}
        </label>
      )}
      <EncodingSelector
        value={fields.terminalEncoding}
        onChange={(v) => { markDirty(); fields.setTerminalEncoding(v); }}
      />
    </>
  );
}

export function NotesSection({ value, onChange, readOnly }: { value: string; onChange: (value: string) => void; readOnly?: boolean }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<NotesMode>("edit");
  return (
    <FormSection label={t("connections.form.sectionNotes")}>
      <NotesFrame className="h-56">
        <NotesEditor value={value} onChange={onChange} readOnly={readOnly} mode={mode} onModeChange={setMode} />
      </NotesFrame>
    </FormSection>
  );
}
