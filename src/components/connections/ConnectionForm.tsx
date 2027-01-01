import { forwardRef, type RefAttributes, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { createHostShortcut } from "@/services/hostLinks";
import { keyCertificate } from "@/services/keyCertificate";
import { agentKeyMaterial, keyMaterial } from "@/services/credentialLogic";
import { Icon } from "@iconify/react";
import EncodingSelector from "./EncodingSelector";
import LocalEchoSelector from "./LocalEchoSelector";
import { useTranslation } from "react-i18next";
import type { ConnectionFormData, AuthType, JumpHost, EnvVar, ProxyOverride, PortKnockSettings, NetbirdSettings, WakeOnLanSettings, DatabaseEngine, DatabaseSettings } from "@/types";
import { normalizeWakeOnLan } from "@/services/wakeOnLan";
import WakeOnLanPanel from "./WakeOnLanPanel";
import { desktopProtocol, desktopSettings, openIcon, parseWebdavUrl, webDefaultPort } from "@/utils/connectionType";
import type { KeepalivePreset } from "@/utils/keepalive";
import type { DetectedPortsMode } from "@/utils/detectedPorts";
import { useDetectedPortsSelect, useKeepaliveSelect } from "@/hooks/useHostOverrideSelect";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import JumpHostsPanel from "./JumpHostsPanel";
import EnvVarsPanel from "./EnvVarsPanel";
import PortKnockPanel, { knockPanelIssues, type KnockStepRow } from "./PortKnockPanel";
import NetbirdPanel from "./NetbirdPanel";
import { completeNetbird } from "@/services/netbirdSettings";
import { submittedSetting } from "./submittedSetting";
import { SlideOver } from "@/components/shared/slideOver";
import { HostPickerPanel } from "@/components/shared/HostPickerPanel";
import { openDatabaseDiscovery } from "@/stores/databaseDiscoveryStore";
import { useUIStore } from "@/stores/uiStore";
import { getSecret } from "@/services/vault";
import { sshDetectDistroDirect } from "@/services/ssh";
import { PROXY_COMMAND_MODE, isCustomProxyMode, proxyCommandWithJumpHosts, proxyFormValue, proxyOverrideOf, resolveDirectHop } from "@/services/proxy";
import { refusedProxyCommandOf } from "@/services/proxyCommandTrust";
import { useStoredSecrets } from "@/hooks/useStoredSecrets";
import { submittedSecrets, useSecretEdits } from "@/hooks/useSecretEdits";
import { useServerLacksSecretType } from "@/services/serverCapabilities";
import { resolveTeamIdForVaultId } from "@/services/teamVaultSecrets";
import { StoredSecretsNote } from "@/components/shared/VaultUnavailableNote";
import { useAutosave } from "@/hooks/useAutosave";
import { auditContextForVaultId } from "@/services/auditContextResolver";
import { reportAuditClientEvent } from "@/services/auditReporter";
import { useUIContributions } from "@/hooks/useUIContributions";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { resolveVaultIdForSave } from "@/hooks/useWritableVaultIds";
import IdentitySelector from "./IdentitySelector";
import { useIdentityBlockedReason } from "@/hooks/useIdentityBlockedReason";
import { assertLoginsStayPut } from "@/services/identityGuard";
import { AgentKeyField } from "./AgentKeyField";
import KeySelector from "./KeySelector";
import { PanelActionsMenu } from "@/components/shared/PanelActionsMenu";
import { PinButton } from "@/components/shared/PinButton";
import { connectionFromForm, findAnyConnection, iconIsOverride, useConnectionStore } from "@/stores/connectionStore";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatKnockSequence, parseKnockSequence, type KnockOverride } from "@/services/portKnock";
import { emptyHostSecrets } from "@/services/hostForm";
import { buildConnectionMenuItems } from "@/utils/connectionMenuItems";
import { useCanConnect } from "@/hooks/useCanConnect";
import { useConnectAsMenuItem } from "@/hooks/useConnectAsMenuItem";
import { NO_CONNECTION, useCredentialPlan } from "@/hooks/useCredentialPlan";
import { VaultPicker } from "@/components/shared/VaultPicker";
import { Toggle } from "@/components/shared/Toggle";
import { FormSelect } from "@/components/shared/FormSelect";
import { toggleKey, useToggle } from "@/stores/toggleSettingsStore";
import { clampToRange, usePolicyLock, usePolicyRange } from "@/stores/policyStore";
import { RangeNote } from "@/components/shared/ManagedNote";
import {
  AUTH_TIMEOUT_POLICY_KEY,
  FORWARD_PORTS_POLICY_KEY,
  HOST_PROXY_MODES,
  MAX_AUTH_TIMEOUT_SECS,
  MIN_AUTH_TIMEOUT_SECS,
  resolveHostAuthTimeout,
  useGlobalAuthTimeoutSecs,
  useGlobalDetectedPorts,
  useGlobalForwardPorts,
  useGlobalKeepalivePreset,
  useGlobalProxy,
} from "@/stores/connectivitySettingsStore";
import { CONNECTION_SECRET_KEYS, knockSequenceKey, proxyPasswordKey, sudoPasswordKey, totpKey, type ConnectionSecretField } from "@/services/teamVaultSecretKeys";
import { savedLoginScripts } from "@/services/loginScripts";
import { PortListInput } from "@/components/shared/PortListInput";
import { useTotpField } from "@/hooks/useTotpField";
import { useSudoPasswordField } from "@/hooks/useSudoPasswordField";
import { TotpFields } from "./TotpFields";
import { SudoPasswordFields } from "./SudoPasswordFields";
import ProxyFields from "./ProxyFields";
import { useIsMobile } from "@/utils/platform";
import { useLocalShellsState } from "@/hooks/useLocalShells";
import { useVaultScopedItems } from "@/hooks/useVaultScopedItems";
import { getConnectionIcon, getConnectionIconColor, getConnectionIconLabel, normalizeDistro } from "@/utils/icons";
import { connectionIconKey } from "@/utils/iconOptions";
import { useDatabaseTest } from "@/hooks/useDatabaseTest";
import { type Protocol, DEFAULT_PORT, NEW_DATABASE, databaseSettingsForSave, defaultPortOf, followDefaultPort, initialProtocol } from "./hostFormDefaults";
import { ConnectionUrlError, DatabaseCaPanel, DatabaseClientCertPanel, DatabaseContainerField, DatabaseEngineField, DatabaseNameField, DatabaseRouteField, DatabaseSafetySection, DatabaseShownField, DatabaseSocketField, DatabaseTlsSection, nextSocketHost, SOCKET_DEFAULT_PATH, socketCapable, socketPathValid, SqlitePathField, useConnectionUrlPaste } from "./DatabaseFields";
import { PgpassPanel } from "./PgpassPanel";
import { databasePatchOf, type ParsedConnection } from "@/lib/database/connectionUrl";
import { isUnixSocketPath } from "@/utils/tunnelFormat";
import { DistroIconPicker } from "./DistroIconPicker";
import { IconTileButton } from "@/components/shared/IconTileButton";
import { PermissionsSection } from "@/components/permissions/PermissionsSection";
import { ManagedBanner, LockedField } from "@/components/sshConfig/ManagedHost";
import { useManagedOwned } from "@/stores/sshConfigStore";
import type { OwnedField } from "@/services/sshConfig/hostFields";
import { ReadOnlyFields, withEditAccess, type EditAccessProps } from "@/components/shared/editAccess";
import {
  PanelShell,
  PanelHeader,
  FormSection,
  formInputClass,
  formInputStyle,
  formLabelClass,
  formLabelStyle,
  formIdentifierProps,
  OptionalLabel,
} from "@/components/shared/Panel";
import { YouConnectAsRow } from "./YouConnectAsRow";
import MuxStatus from "./MuxStatus";
import { LoginScriptsRow, LoginScriptsSlideOver, useLoginScriptsField } from "./loginScriptsField";
import { isSecurityKeyFile } from "@/components/keychain/keyDetection";
import { SecurityKeyError } from "@/components/keychain/SecurityKeyError";
import { FieldError, useReportBlocked, useReportValue, useRequiredField, type MobileEditFormProps } from "@/components/shared/fieldValidation";
import { SecretInput, TagsAndFolderFields, vaultPickHandler } from "@/components/shared/vaultObjectForm";
import { normalizeNotes } from "@/components/notes/notesText";
import { reasonTitle } from "@/components/shared/greyed";
import {
  AdvancedDisclosure,
  DrillInRow,
  GreyedGroup,
  OverrideRow,
  SettingRow,
  HostCommandFields,
  NotesSection,
  hostCommandFieldsSet,
  useHostCommandFields,
  useConnectionFormShell,
  type ConnectionFormHandle,
  type ConnectionFormProps,
} from "./formShared";

type Props = ConnectionFormProps & MobileEditFormProps & {
  /** Mobile embed: hide the desktop PanelHeader (close, actions) and the
   *  VaultPicker subheader so the mobile screen owns the single header.
   *  Desktop default is undefined → unchanged behavior. */
  hideChrome?: boolean;
};

const DEFAULT_USERNAME: Record<Protocol, string> = { ssh: "root", ftp: "", webdav: "", web: "", database: "", vnc: "", rdp: "", telnet: "", local: "" };

const keyFamily = (p: Protocol) => (p === "database" ? "database" : "ssh");

const parseAuthTimeout = (draft: string): number | undefined => {
  const n = Math.round(Number(draft));
  return draft.trim() && Number.isFinite(n) ? clampToRange({ min: MIN_AUTH_TIMEOUT_SECS, max: MAX_AUTH_TIMEOUT_SECS }, n) : undefined;
};

const USER_HOST_RE = /^([^\s@]+)@([^\s@:]+)(?::(\d{1,5}))?$/;
const FOOTER_BUTTON = "h-9 rounded-lg text-sm font-medium flex items-center justify-center gap-2";

function splitUserHost(value: string): { user: string; host: string; port?: number } | null {
  const m = USER_HOST_RE.exec(value.trim());
  if (!m) return null;
  const port = m[3] ? Number(m[3]) : undefined;
  return { user: m[1], host: m[2], port: port && port <= 65535 ? port : undefined };
}

const ConnectionFormEditor = forwardRef<ConnectionFormHandle, Props & EditAccessProps>(function ConnectionFormEditor({ initial, placement, onSubmit, onClose, onDuplicate, onConnect, onDelete, vaults, hideChrome, revealErrors, onBlockedChange, onMoveToVault, onCopyToVault, onIconChange, readOnly }, ref) {
  const { t } = useTranslation();
  const owned = useManagedOwned(initial?.id);
  const locks = (f: OwnedField) => owned.includes(f);
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState<number | "">(initial?.port ?? 22);
  const [protocol, setProtocol] = useState<Protocol>(initialProtocol(initial?.connection_type));
  const [username, setUsername] = useState(initial?.username ?? DEFAULT_USERNAME[protocol]);
  const [ftpSecure, setFtpSecure] = useState(initial?.ftp_secure ?? false);
  const [webdavUrl, setWebdavUrl] = useState(initial?.webdav_url ?? "");
  const [webSecure, setWebSecure] = useState(initial?.web_secure ?? true);
  const [viewOnly, setViewOnly] = useState(!!(initial && desktopSettings(initial)?.view_only));
  const [domain, setDomain] = useState(initial?.rdp?.domain ?? "");
  const [kdc, setKdc] = useState(initial?.rdp?.kdc ?? "");
  const [gateway, setGateway] = useState(initial?.rdp_gateway?.host ?? "");
  const [gatewayIdentityId, setGatewayIdentityId] = useState<string | null>(initial?.rdp_gateway?.identity_id ?? null);
  const [db, setDb] = useState<DatabaseSettings>(initial?.database ?? NEW_DATABASE);
  const [showCa, setShowCa] = useState(false);
  const [showClientCert, setShowClientCert] = useState(false);
  const [showPgpass, setShowPgpass] = useState(false);
  const isFtp = protocol === "ftp";
  const isWebdav = protocol === "webdav";
  const isWeb = protocol === "web";
  const isDb = protocol === "database";
  const isVnc = protocol === "vnc";
  const isTelnet = protocol === "telnet";
  const isLocal = protocol === "local";
  const desktop = desktopProtocol({ connection_type: protocol });
  const viaGateway = desktop === "rdp" && !!gateway.trim();
  const isSqlite = isDb && db.engine === "sqlite";
  // A database on a Unix socket keeps the socket path as its host, as port forwards do. The route is
  // its own state, so editing the path never flips the form to TCP.
  const [socketRoute, setSocketRoute] = useState(() => isUnixSocketPath(initial?.host ?? ""));
  const [socketTyped, setSocketTyped] = useState(false);
  const canSocket = isDb && socketCapable(db.engine) && !db.container;
  const dbSocket = canSocket && socketRoute;
  const routeTo = (socket: boolean, nextHost: string) => {
    setSocketRoute(socket);
    setHost(nextHost);
  };
  const fileOnly = protocol !== "ssh";
  const usesIdentity = !fileOnly || isDb || !!desktop || isTelnet;
  const dialsRoute = !fileOnly || !!desktop || isTelnet;
  const webdavTarget = isWebdav ? parseWebdavUrl(webdavUrl) : null;
  const [tags, setTags] = useState<string[]>(initial?.tags ?? []);
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [identityId, setIdentityId] = useState<string | null>(initial?.identity_id ?? null);
  const [keyId, setKeyId] = useState<string | null>(initial?.key_id ?? null);
  const [agentLogin, setAgentLogin] = useState(initial?.key_id ? undefined : initial?.ssh_agent);
  const [jumpHosts, setJumpHosts] = useState<JumpHost[]>(initial?.jump_hosts ?? []);
  const [showChaining, setShowChaining] = useState(false);
  const [showImportHost, setShowImportHost] = useState(false);
  const [envVars, setEnvVars] = useState<EnvVar[]>(initial?.env_vars ?? []);
  const [showEnvVars, setShowEnvVars] = useState(false);
  const [portKnock, setPortKnock] = useState<PortKnockSettings>(initial?.port_knock ?? { enabled: false });
  const [knockSteps, setKnockSteps] = useState<KnockStepRow[]>([]);
  const [showKnock, setShowKnock] = useState(false);
  const [netbird, setNetbird] = useState<NetbirdSettings | undefined>(initial?.netbird);
  const [showNetbird, setShowNetbird] = useState(false);
  const [wakeOnLan, setWakeOnLan] = useState<WakeOnLanSettings | undefined>(initial?.wake_on_lan);
  const [showWakeOnLan, setShowWakeOnLan] = useState(false);
  const [agentForwarding, setAgentForwarding] = useState(initial?.agent_forwarding ?? false);
  const [legacyAlgorithms, setLegacyAlgorithms] = useState(initial?.legacy_algorithms ?? false);
  const [pingDisabled, setPingDisabled] = useState(initial?.ping_disabled ?? false);
  const [shareConnection, setShareConnection] = useState(initial?.share_connection ?? false);
  const [shellIntegration, setShellIntegration] = useState<"" | "on" | "off">(
    initial?.shell_integration === undefined ? "" : initial.shell_integration ? "on" : "off",
  );
  const [globalShellIntegration] = useToggle("shell-integration");
  const [globalKeepalive] = useGlobalKeepalivePreset();
  const keepalive = useKeepaliveSelect();
  const [globalDetectedPorts] = useGlobalDetectedPorts();
  const detectedPortsSelect = useDetectedPortsSelect();
  const [globalForwardPorts] = useGlobalForwardPorts();
  const forwardPortsLock = usePolicyLock(FORWARD_PORTS_POLICY_KEY);
  const [globalAuthTimeout] = useGlobalAuthTimeoutSecs();
  const authTimeoutLock = usePolicyLock(AUTH_TIMEOUT_POLICY_KEY);
  const authTimeoutRange = usePolicyRange(AUTH_TIMEOUT_POLICY_KEY);
  const [globalPersist] = useToggle("persistent-sessions");
  const [telnetOn] = useToggle("telnet");
  const [localEcho, setLocalEcho] = useState(initial?.telnet_local_echo);
  const shellLock = usePolicyLock(toggleKey("shell-integration"));
  const persistLock = usePolicyLock(toggleKey("persistent-sessions"));
  const [globalProxy] = useGlobalProxy();
  const isMobile = useIsMobile();
  const [proxyOverride, setProxyOverride] = useState<ProxyOverride | null>(initial?.proxy ?? null);
  const [proxyPassword, setProxyPassword] = useState("");
  const [proxyPasswordSaved, setProxyPasswordSaved] = useState(false);
  const [keepalivePreset, setKeepalivePreset] = useState<KeepalivePreset | "">(initial?.keepalive_preset ?? "");
  const [detectedPorts, setDetectedPorts] = useState<DetectedPortsMode | "">(initial?.detected_ports ?? "");
  const [forwardPorts, setForwardPorts] = useState(initial?.forward_ports ?? "");
  const [authTimeoutSecs, setAuthTimeoutSecs] = useState(initial?.auth_timeout_secs?.toString() ?? "");
  const [persistSession, setPersistSession] = useState<"" | "on" | "off">(
    initial?.persist_session === undefined ? "" : initial.persist_session ? "on" : "off",
  );
  const [distro, setDistro] = useState(initial?.distro ?? "");
  const [icon, setIcon] = useState(initial?.icon ?? "");
  const [localShell, setLocalShell] = useState(initial?.local?.shell ?? "");
  const [localCwd, setLocalCwd] = useState(initial?.local?.cwd ?? "");
  const [localStartupCommand, setLocalStartupCommand] = useState(initial?.local?.startup_command ?? "");
  const { shells: localShells } = useLocalShellsState();
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [showDistroPicker, setShowDistroPicker] = useState(false);
  const [detectingDistro, setDetectingDistro] = useState(false);
  const [distroError, setDistroError] = useState("");
  const [distroRefusedCommand, setDistroRefusedCommand] = useState<string>();
  const hasAdvanced = !!(initial?.jump_hosts?.length || initial?.env_vars?.length || initial?.pre_command || initial?.post_command || initial?.pre_snippet_id || initial?.post_snippet_id || initial?.pre_command_mode === "custom" || savedLoginScripts(initial).length || initial?.terminal_encoding || initial?.agent_forwarding || initial?.legacy_algorithms || initial?.ping_disabled || initial?.share_connection || initial?.shell_integration !== undefined || initial?.keepalive_preset || initial?.auth_timeout_secs || initial?.detected_ports || initial?.persist_session !== undefined || initial?.proxy || initial?.port_knock?.enabled || initial?.netbird || initial?.wake_on_lan);
  const [showAdvanced, setShowAdvanced] = useState(hasAdvanced);
  const shell = useConnectionFormShell(initial, placement);
  const { vaultId, pickVault, folderId, keepSavedOnCancel, isPinned, togglePin } = shell;
  const hostCommands = useHostCommandFields(initial, vaultId);
  const loginScripts = useLoginScriptsField(initial, vaultId);
  const userEditedRef = useRef(false);
  const prevVaultIdRef = useRef(vaultId);
  const secretEdits = useSecretEdits<ConnectionSecretField>();
  const totp = useTotpField(vaultId, secretEdits);
  const sudo = useSudoPasswordField(vaultId, secretEdits);
  // Unlike an edit, not over with its save.
  const knockTouched = useRef(false);
  const secretsRead = useRef(false);
  // Anchor the icon picker to the whole tile+label row so the desktop float matches the
  // row width (as the old inline picker did) instead of overflowing from the 40px tile.
  const iconRowRef = useRef<HTMLDivElement>(null);

  const { identities, teamIdentities, loadIdentities } = useIdentityStore();
  const { keys, teamKeys, loadKeys } = useKeyStore();
  const relevantIdentities = useVaultScopedItems(vaultId, identities, teamIdentities);
  const relevantKeys = useVaultScopedItems(vaultId, keys, teamKeys);
  useEffect(() => {
    if (prevVaultIdRef.current !== vaultId) {
      prevVaultIdRef.current = vaultId;
      setIdentityId(null);
      setKeyId(null);
      setJumpHosts((hops) => hops.filter((hop) => {
        const target = findAnyConnection(hop.connection_id);
        return !target || (target.vault_id ?? "personal") === hostCommands.vaultId;
      }));
    }
  }, [vaultId]);
  const setActiveNav = useUIStore((s) => s.setActiveNav);
  const setConnectionDistro = useConnectionStore((s) => s.setDistro);
  const contributions = useUIContributions("connection.panelActions", initial);
  const { toggleExcluded, isObjectSynced } = useSyncPrefsStore();
  const isSynced = initial ? isObjectSynced(initial.id, "connection") : true;

  useEffect(() => {
    void loadIdentities();
    void loadKeys();
  }, [loadIdentities, loadKeys]);


  // Load existing secrets when editing
  const storedKeyFits = initial?.connection_type !== "database" || !!initial.database?.client_cert_pem;
  const storedSecrets = useStoredSecrets(
    initial?.id,
    vaultId,
    {
      password: initial ? `password:${initial.id}` : null,
      privateKey: initial && !initial.key_id ? `key:${initial.id}` : null,
      passphrase: initial && !initial.key_id ? `passphrase:${initial.id}` : null,
      knockSequence: initial && dialsRoute ? knockSequenceKey(initial.id) : null,
      totp: initial && !fileOnly ? totpKey(initial.id) : null,
      sudo: initial && !fileOnly ? sudoPasswordKey(initial.id) : null,
      loginSecrets: loginScripts.secretsKey,
    },
    (v) => {
      const opening = !secretsRead.current;
      secretsRead.current = true;
      if (v.password !== undefined && !secretEdits.edited("password")) setPassword(v.password);
      if (v.privateKey !== undefined && !secretEdits.edited("private_key")) {
        // Only a key found on opening can be a leftover; one a sync brings is a client key whose certificate may follow.
        if (storedKeyFits || !opening || !v.privateKey) setPrivateKey(v.privateKey);
        else secretEdits.mark("private_key");
      }
      if (v.passphrase !== undefined && !secretEdits.edited("passphrase")) setPassphrase(v.passphrase);
      totp.load(v.totp);
      sudo.load(v.sudo);
      loginScripts.loadSecrets(v.loginSecrets);
      if (v.knockSequence !== undefined && !secretEdits.edited("knock_sequence")) {
        try {
          const steps = v.knockSequence ? parseKnockSequence(v.knockSequence) : [];
          // Other secrets may be what changed; new rows would save the host again.
          setKnockSteps((shown) => formatKnockSequence(shown) === formatKnockSequence(steps) ? shown : steps.map((step) => ({ ...step, id: crypto.randomUUID() })));
        } catch { /* an unparseable stored sequence loads as empty */ }
      }
    },
  );

  const secretsHidden = storedSecrets === "forbidden";

  const initialId = initial?.id;
  const initialProxyHasPassword = isCustomProxyMode(initial?.proxy?.mode);
  useEffect(() => {
    if (!initialId || !initialProxyHasPassword) return;
    getSecret(proxyPasswordKey(initialId)).then((v) => setProxyPasswordSaved(!!v)).catch(() => {});
  }, [initialId, initialProxyHasPassword]);

  const identityBlocked = useIdentityBlockedReason(initial);
  const gatewayIdentityBlocked = useIdentityBlockedReason(initial && { ...initial, identity_id: initial.rdp_gateway?.identity_id });

  const selectedIdentity = relevantIdentities.find((i) => i.id === identityId) ?? null;

  const knockServerTooOld = useServerLacksSecretType("connection_knock_sequence") && resolveTeamIdForVaultId(vaultId) !== null;

  const editedKnockSequence = () => {
    if (!secretEdits.edited("knock_sequence") || knockServerTooOld) return null;
    const issues = knockPanelIssues({ enabled: true }, knockSteps, "direct");
    if (issues.includes("port") || (portKnock.enabled && issues.includes("empty"))) return null;
    return formatKnockSequence(knockSteps);
  };

  /** The host signs in with the key pasted into this form, if any. */
  const typedKey = !identityId && !keyId && !agentLogin;

  const buildSubmit = () => {
    const local = {
      shell: localShell.trim() || undefined,
      cwd: localCwd.trim() || undefined,
      startup_command: localStartupCommand.trim() || undefined,
    };
    const localSettings = local.shell || local.cwd || local.startup_command ? local : undefined;
    const cleanEnvVars = envVars
      .map((e) => ({ ...e, key: e.key.trim() }))
      .filter((e) => e.key !== "");
    const common = {
      name: name.trim() || undefined,
      tags,
      folder_id: folderId ?? undefined,
      vault_id: resolveVaultIdForSave(vaultId),
      icon,
      notes: normalizeNotes(notes),
      // Preserve local terminal settings across protocol switches in either direction.
      local: localSettings,
    };
    const identityUsername = identityId && selectedIdentity ? selectedIdentity.username : username;
    const passwordSignIn = {
      username: identityUsername,
      auth_type: "password",
      identity_id: identityId ?? undefined,
      connection_type: protocol,
    } as const;
    const route = {
      jump_hosts: jumpHosts.length > 0 ? jumpHosts : undefined,
      proxy: proxyOverride ?? undefined,
      port_knock: initial?.port_knock || portKnock.enabled || knockSteps.length ? portKnock : undefined,
      wake_on_lan: submittedSetting(wakeOnLan, initial?.wake_on_lan, normalizeWakeOnLan),
    };
    const routeSecrets = {
      proxy_password: secretEdits.toSave("proxy_password", proxyPassword),
      knock_sequence: editedKnockSequence(),
    };
    const submitAuthType: AuthType = identityId && selectedIdentity
      ? (selectedIdentity.key_id ? "key" : "password")
      : (keyId || agentLogin || privateKey.trim()) ? "key" : "password";
    if (isDb) {
      return {
        data: {
          ...common,
          ...passwordSignIn,
          host: isSqlite ? "" : host,
          port: isSqlite ? 0 : (port || defaultPortOf("database", db.engine) || 0),
          jump_hosts: isSqlite ? undefined : route.jump_hosts,
          database: databaseSettingsForSave(db),
        } as ConnectionFormData,
        secrets: {
          ...emptyHostSecrets(),
          password: secretEdits.toSave("password", password),
          private_key: secretEdits.toSave("private_key", privateKey),
        },
      };
    }
    if (desktop || isTelnet) {
      const rdpGateway = viaGateway ? { host: gateway.trim(), identity_id: gatewayIdentityId ?? undefined } : undefined;
      const settings = desktop === "rdp"
        ? { rdp: { domain: domain.trim() || undefined, kdc: kdc.trim() || undefined, view_only: viewOnly }, rdp_gateway: rdpGateway }
        : desktop === "vnc" ? { vnc: { view_only: viewOnly } }
        // Legacy network gear often talks GBK, Big5 or a Latin code page rather than UTF-8.
        : { terminal_encoding: hostCommands.terminalEncoding || undefined, telnet_local_echo: localEcho, ...loginScripts.toSave };
      return {
        data: { ...common, ...passwordSignIn, ...route, host, port: port || DEFAULT_PORT[desktop ?? "telnet"], ...settings } as ConnectionFormData,
        secrets: {
          ...emptyHostSecrets(),
          ...routeSecrets,
          password: secretEdits.toSave("password", password),
          login_secrets: isTelnet ? loginScripts.editedSecrets(storedSecrets) : null,
        },
      };
    }
    const sshData: ConnectionFormData = {
      ...common,
      host,
      port: port || 22,
      username: identityUsername,
      auth_type: submitAuthType,
      identity_id: identityId ?? undefined,
      key_id: !identityId ? (keyId ?? undefined) : undefined,
      ssh_agent: !identityId ? agentLogin : undefined,
      ...route,
      env_vars: cleanEnvVars.length > 0 ? cleanEnvVars : undefined,
      agent_forwarding: agentForwarding,
      legacy_algorithms: legacyAlgorithms,
      pre_command: hostCommands.preCommand.trim() || undefined,
      post_command: hostCommands.postCommand.trim() || undefined,
      pre_snippet_id: hostCommands.preSnippetId,
      post_snippet_id: hostCommands.postSnippetId,
      pre_command_mode: hostCommands.preCommandMode,
      ask_vars_each_time: hostCommands.askVarsEachTime,
      ...loginScripts.toSave,
      terminal_encoding: hostCommands.terminalEncoding || undefined,
      distro: distro || undefined,
      ping_disabled: pingDisabled || undefined,
      share_connection: shareConnection || undefined,
      shell_integration: shellIntegration === "" ? undefined : shellIntegration === "on",
      keepalive_preset: keepalivePreset || undefined,
      auth_timeout_secs: parseAuthTimeout(authTimeoutSecs),
      detected_ports: detectedPorts || undefined,
      forward_ports: forwardPorts || undefined,
      persist_session: persistSession === "" ? undefined : persistSession === "on",
      netbird: submittedSetting(netbird, initial?.netbird, completeNetbird),
    };
    if (isLocal) {
      return {
        data: {
          // Hidden SSH fields stay intact across a switch to Local, so switching
          // back does not lose the address, username, identity or login scripts.
          ...sshData,
          port: port === "" ? (initial?.port ?? 0) : port,
          connection_type: "local",
          shell_integration: shellIntegration === "" ? initial?.shell_integration : shellIntegration === "on",
          local: localSettings,
        } as ConnectionFormData,
        secrets: { ...emptyHostSecrets() },
      };
    }
    if (fileOnly) {
      return {
        data: {
          ...common,
          host: webdavTarget?.host ?? host,
          port: webdavTarget?.port ?? (port || (isWeb ? webDefaultPort(webSecure) : DEFAULT_PORT.ftp)),
          username,
          auth_type: "password",
          connection_type: protocol,
          ...(isFtp
            ? { ftp_secure: ftpSecure }
            : isWeb
              ? { web_secure: webSecure }
              : { webdav_url: webdavTarget?.url, proxy: proxyOverride ?? undefined }),
        } as ConnectionFormData,
        secrets: {
          ...emptyHostSecrets(),
          password: secretEdits.toSave("password", password),
          proxy_password: isWebdav ? secretEdits.toSave("proxy_password", proxyPassword) : null,
        },
      };
    }
    return {
      data: sshData,
      secrets: {
        ...emptyHostSecrets(),
        password: secretEdits.toSave("password", password),
        private_key: typedKey ? secretEdits.toSave("private_key", privateKey) : null,
        passphrase: typedKey ? secretEdits.toSave("passphrase", passphrase) : null,
        ...routeSecrets,
        totp: totp.edited(),
        sudo_password: sudo.edited(),
        login_secrets: loginScripts.editedSecrets(storedSecrets),
      },
    };
  };

  const readyToSave = (isLocal
    ? !!(initial || name.trim() || localShell.trim() || localCwd.trim() || localStartupCommand.trim())
    : isWebdav ? !!webdavTarget
    : isSqlite ? !!db.sqlite_path?.trim()
    : dbSocket ? socketPathValid(host)
    : !!host.trim() && (port === "" || (port >= 1 && port <= 65535)))
    && ((protocol !== "ssh" && !isTelnet) || loginScripts.valid);

  const usesSecurityKey = protocol === "ssh" && typedKey && isSecurityKeyFile(privateKey);

  const { schedule, markDirty: _markDirty, flushAndClose, flush, saveState, blocked } = useAutosave({
    onSave: () => { const { data, secrets } = buildSubmit(); return keepSavedOnCancel(loginScripts.trackSave(secrets.login_secrets, secretEdits.trackSave(submittedSecrets(secrets), onSubmit(data, secrets)))); },
    // A host saved with a security key before the check can still be edited.
    canSave: () => readyToSave && !(usesSecurityKey && secretEdits.edited("private_key")),
    readOnly,
    flushOnUnmount: hideChrome,
  });
  const markDirty = useCallback(() => { userEditedRef.current = true; _markDirty(); }, [_markDirty]);
  useReportBlocked(blocked, onBlockedChange);
  const hostField = useRequiredField(host, { enabled: !!hideChrome && !isWebdav && !isSqlite && !isLocal, reveal: revealErrors });
  const sqliteField = useRequiredField(db.sqlite_path ?? "", { enabled: !!hideChrome && isSqlite, reveal: revealErrors });
  const webdavField = useRequiredField(webdavUrl, { enabled: !!hideChrome && isWebdav, reveal: revealErrors });


  // Secrets count by their edits: saving because a sync filled one in would put this form's other fields over the synced ones.
  // The automatic answers still go by value, as they are saved again under a new key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => schedule(), [name, host, port, username, protocol, ftpSecure, webSecure, viewOnly, domain, kdc, gateway, gatewayIdentityId, webdavUrl, db, secretEdits.changes, identityId, keyId, agentLogin, folderId, tags, vaultId, jumpHosts, envVars, agentForwarding, legacyAlgorithms, hostCommands.preCommand, hostCommands.postCommand, hostCommands.preSnippetId, hostCommands.postSnippetId, hostCommands.preCommandMode, hostCommands.askVarsEachTime, hostCommands.terminalEncoding, loginScripts.scripts, loginScripts.secrets, localEcho, distro, icon, localShell, localCwd, localStartupCommand, pingDisabled, shareConnection, shellIntegration, keepalivePreset, authTimeoutSecs, detectedPorts, forwardPorts, persistSession, proxyOverride, portKnock, netbird, wakeOnLan, notes]);

  // Left on, a switch whose sequence the server refused fails every teammate's connect.
  useEffect(() => {
    if (!knockServerTooOld || !knockTouched.current) return;
    markDirty();
    setPortKnock((current) => (current.enabled ? { ...current, enabled: false } : current));
  }, [knockServerTooOld, markDirty]);

  useImperativeHandle(ref, () => ({ flush, isDirty: () => userEditedRef.current }), [flush]);

  const handleClose = () => flushAndClose(onClose);

  const patchDb = (patch: Partial<DatabaseSettings>) => {
    markDirty();
    setDb((d) => ({ ...d, ...patch }));
  };

  const changeEngine = (engine: DatabaseEngine) => {
    if (dbSocket) routeTo(socketCapable(engine), nextSocketHost(host, db.engine, engine));
    patchDb({ engine });
    setPort((p) => followDefaultPort(p, defaultPortOf("database", engine)));
  };

  const { testing, test } = useDatabaseTest();
  const testConnection = () => {
    const { data, secrets } = buildSubmit();
    const conn = connectionFromForm(data, { id: initial?.id ?? crypto.randomUUID(), now: new Date().toISOString(), prev: initial });
    void test(conn, { password: identityId ? undefined : (secrets.password ?? undefined), clientKey: secrets.private_key ?? undefined });
  };

  const applyConnection = (c: ParsedConnection) => {
    patchDb(databasePatchOf(c));
    if (c.engine === "sqlite") return;
    routeTo(socketCapable(c.engine) && isUnixSocketPath(c.host), c.host);
    setPort(c.port ?? defaultPortOf("database", c.engine));
    if (c.user || c.password) setIdentityId(null);
    if (c.user) setUsername(c.user);
    secretEdits.mark("password");
    setPassword(c.password ?? "");
  };
  const urlPaste = useConnectionUrlPaste(applyConnection);

  const applyHostInput = (value: string) => {
    if (canSocket && isUnixSocketPath(value)) {
      setSocketTyped(true);
      routeTo(true, value);
      return;
    }
    const target = protocol === "ssh" ? splitUserHost(value) : null;
    if (!target) { setHost(value); return; }
    setHost(target.host);
    if (!identityId) setUsername(target.user);
    if (target.port) setPort(target.port);
  };

  const connectNow = () => {
    flush();
    onConnect?.();
  };

  const knockOverride = (): KnockOverride => ({
    settings: portKnock,
    sequence: editedKnockSequence() ?? undefined,
  });
  const bastionName = jumpHosts[0] ? connectionDisplayName(findAnyConnection(jumpHosts[0].connection_id) ?? jumpHosts[0]) : null;

  const handleTogglePassword = useCallback(() => {
    if (!showPassword && initial && password) {
      reportAuditClientEvent(auditContextForVaultId(vaultId), "secret.viewed", {
        target_type: "connection",
        target_id: initial.id,
        target_name: initial.name?.trim() || initial.host,
        metadata: { kind: "password" },
      });
    }
    setShowPassword((v) => !v);
  }, [showPassword, initial, password, vaultId]);

  const visibleIcon = connectionIconKey({ icon, distro, connection_type: protocol, database: db });
  useReportValue(visibleIcon, onIconChange);

  const shellIntegrationOptions = useMemo(() => [
    { value: "", label: t("connections.form.inheritShellIntegration", { state: globalShellIntegration ? t("connections.common.on") : t("connections.common.off") }) },
    { value: "on", label: t("connections.common.on") },
    { value: "off", label: t("connections.common.off") },
  ], [globalShellIntegration, t]);

  const persistOptions = useMemo(() => [
    { value: "", label: t("connections.form.inheritPersist", { state: globalPersist ? t("connections.common.on") : t("connections.common.off") }) },
    { value: "on", label: t("connections.common.on") },
    { value: "off", label: t("connections.common.off") },
  ], [globalPersist, t]);

  const hasProxyCommand = proxyOverride?.command !== undefined;
  const commandUnavailable = hasProxyCommand ? undefined
    : isMobile ? t("connections.form.proxy.commandDesktopOnly")
    : jumpHosts.length > 0 ? t("connections.form.proxy.commandNotWithJumpHosts")
    : undefined;
  const proxyModes = useMemo(() => [
    { value: "", label: t("connections.form.proxy.inherit", { label: t(`settings.hosts.proxy.modes.${globalProxy.mode}`) }) },
    ...HOST_PROXY_MODES.map((m) => ({ value: m, label: t(`connections.form.proxy.modes.${m}`) })),
    // Only SSH dials its first hop through a program's stdin and stdout.
    ...(protocol === "ssh" || hasProxyCommand
      ? [{
        value: PROXY_COMMAND_MODE,
        label: t(`connections.form.proxy.modes.${PROXY_COMMAND_MODE}`),
        disabled: !!commandUnavailable,
        disabledTitle: commandUnavailable,
        sublabel: commandUnavailable,
      }]
      : []),
  ], [globalProxy.mode, protocol, hasProxyCommand, commandUnavailable, t]);

  const applyIcon = useCallback((nextIcon: string) => {
    setIcon(iconIsOverride({ icon: nextIcon, distro }) ? nextIcon : "");
    setDistroError("");
    markDirty();
  }, [distro, markDirty]);

  const applyDetectedDistro = useCallback((nextDistro: string) => {
    const normalized = normalizeDistro(nextDistro);
    setDistro(normalized);
    setIcon("");
    setDistroError("");
    markDirty();
    if (initial) {
      void setConnectionDistro(initial.id, normalized).catch((err) => setDistroError(String(err)));
    }
  }, [initial, markDirty, setConnectionDistro]);

  const detectDistroFromForm = useCallback(async () => {
    if (!host.trim()) return;
    setDetectingDistro(true);
    setDistroError("");
    setDistroRefusedCommand(undefined);
    try {
      let detectUsername = username;
      let detectPassword = password || undefined;
      let detectPrivateKey = privateKey || undefined;
      let detectPassphrase = passphrase || undefined;
      const typedOrStored = async (field: "password" | "private_key" | "passphrase", typed: string) => {
        const value = secretEdits.edited(field) || !initial ? typed : await getSecret(CONNECTION_SECRET_KEYS[field](initial.id)).catch(() => null);
        return value || undefined;
      };

      if (identityId && selectedIdentity) {
        await assertLoginsStayPut(initial ?? undefined, {
          ...initial, host: host.trim(), port: port || 22, identity_id: identityId, proxy: proxyOverride ?? undefined,
        });
        detectUsername = selectedIdentity.username;
        detectPassword = (await getSecret(`identity:${identityId}:password`).catch(() => null)) ?? undefined;
        detectPrivateKey = selectedIdentity.key_id
          ? await keyMaterial(selectedIdentity.key_id, (k) => getSecret(k).catch(() => null), keyCertificate)
          : undefined;
        detectPassphrase = undefined;
      } else if (keyId) {
        detectPrivateKey = await keyMaterial(keyId, (k) => getSecret(k).catch(() => null), keyCertificate);
        detectPassphrase = undefined;
        detectPassword = await typedOrStored("password", password);
      } else if (initial) {
        detectPassword = await typedOrStored("password", password);
        detectPrivateKey = await typedOrStored("private_key", privateKey);
        detectPassphrase = await typedOrStored("passphrase", passphrase);
      }
      if (!identityId && agentLogin) {
        detectPrivateKey = agentKeyMaterial(agentLogin);
        detectPassphrase = undefined;
      }

      const detected = await sshDetectDistroDirect({
        host: host.trim(),
        port: port || 22,
        username: detectUsername.trim(),
        password: detectPassword,
        privateKey: detectPrivateKey,
        passphrase: detectPassphrase,
        legacyAlgorithms,
        authTimeoutSecs: resolveHostAuthTimeout(parseAuthTimeout(authTimeoutSecs)),
        ...(await resolveDirectHop(
          { id: initial?.id ?? "", proxy: initial?.proxy, port_knock: initial?.port_knock },
          { proxy: proxyOverride, password: secretEdits.edited("proxy_password") ? proxyPassword || undefined : undefined, knock: knockOverride() },
        )),
      });
      applyDetectedDistro(detected);
    } catch (err) {
      setDistroError(String(err));
      setDistroRefusedCommand(refusedProxyCommandOf(err));
    } finally {
      setDetectingDistro(false);
    }
  }, [applyDetectedDistro, host, identityId, keyId, agentLogin, initial, legacyAlgorithms, authTimeoutSecs, passphrase, password, port, privateKey, proxyOverride, proxyPassword, secretEdits.pending, selectedIdentity, username, portKnock, knockSteps]);

  const canConnect = useCanConnect({ id: initial?.id ?? "", vault_id: initial?.vault_id ?? "" });
  const credential = useCredentialPlan(initial ?? NO_CONNECTION);
  const isTeamHost = !!initial && !!credential.teamId;
  const connectAs = useConnectAsMenuItem(initial, credential, () => onConnect?.());
  const panelItems = initial ? buildConnectionMenuItems({
    t,
    canEdit: !readOnly,
    contributions,
    vaults,
    isSynced,
    pingDisabled,
    onConnect: canConnect ? () => onConnect?.() : undefined,
    connectAs,
    onDuplicate: () => onDuplicate?.(),
    onCreateShortcut: () => void createHostShortcut(initial),
    onMoveToVault,
    onCopyToVault,
    onToggleSync: () => toggleExcluded(initial.id),
    onTogglePing: () => { markDirty(); setPingDisabled((v) => !v); },
    onDelete: onDelete ? () => onDelete() : undefined,
  }) : [];

  const chainingRow = (
    <DrillInRow
      icon="lucide:waypoints"
      label={t("connections.common.hostsChaining")}
      count={jumpHosts.length}
      value={isDb || desktop || isTelnet ? (bastionName ?? undefined) : undefined}
      onClick={() => setShowChaining(true)}
      locked={locks("jump_hosts")}
      disabledReason={hasProxyCommand && jumpHosts.length === 0 ? t("connections.form.proxy.jumpHostsNotWithCommand") : undefined}
    />
  );

  const knockRow = (
    <DrillInRow
      icon="lucide:door-closed-locked"
      label={t("connections.knock.title")}
      count={portKnock.enabled ? knockSteps.length : 0}
      onClick={() => setShowKnock(true)}
    />
  );

  const wakeOnLanRow = (
    <DrillInRow icon="lucide:sunrise" label={t("connections.wakeOnLan.title")} count={wakeOnLan && normalizeWakeOnLan(wakeOnLan) ? 1 : 0} onClick={() => setShowWakeOnLan(true)} />
  );

  const proxyFields = (
  <ProxyFields
    modes={proxyModes}
    value={proxyFormValue(proxyOverride)}
    onChange={(p) => { markDirty(); setProxyOverride(proxyOverrideOf(p)); }}
    commandError={proxyCommandWithJumpHosts(proxyOverride, jumpHosts.length) ? t("connections.form.proxy.commandWithJumpHosts") : undefined}
    password={proxyPassword}
    passwordSaved={proxyPasswordSaved}
    onPasswordChange={(pw) => { markDirty(); secretEdits.mark("proxy_password"); setProxyPassword(pw); }}
    disabled={readOnly}
    className="pb-1"
    scope="host"
    renderRow={(select, locked) => (
      <SettingRow icon="lucide:globe" label={t("connections.form.proxy.label")} locked={locked}>{select}</SettingRow>
    )}
  />
  );

  return (
    <div className="relative flex flex-col h-full overflow-hidden">
    <PanelShell>
      {!hideChrome && (
        <PanelHeader
          icon={initial ? "lucide:pencil" : "lucide:plus"}
          title={initial ? t("connections.form.titleEdit") : t("connections.form.titleNew")}
          subtitle={<VaultPicker vaultId={vaultId} onChange={vaultPickHandler({ existing: !!initial, onMoveToVault, flush, pick: (id) => pickVault(id, markDirty) })} disabled={readOnly} />}
          onClose={handleClose}
          saveState={initial ? saveState : undefined}
          actions={initial ? (
            <>
              <PinButton pinned={isPinned} onToggle={togglePin} />
              {panelItems.length > 0 && <PanelActionsMenu items={panelItems} />}
            </>
          ) : undefined}
        />
      )}

      <div className="flex flex-col flex-1 overflow-y-auto">
        <div className="flex-1 px-4 py-4 space-y-3">

          <StoredSecretsNote state={storedSecrets} />
          <ManagedBanner id={initial?.id} />

          <ReadOnlyFields readOnly={readOnly} className="space-y-3">
          <FormSection label={t("connections.form.sectionConnection")}>
            <LockedField label={t("connections.form.protocol")} locked={locks("connection_type")}>
              <FormSelect
                value={protocol}
                title={t("connections.form.protocol")}
                options={[
                  { value: "ssh", label: t("connections.form.protocolSsh") },
                  {
                    value: "local",
                    label: t("connections.form.protocolLocal"),
                    ...(isMobile && initial?.connection_type !== "local"
                      ? { disabled: true, disabledTitle: t("common.toast.localHostDesktopOnly") }
                      : {}),
                  },
                  { value: "ftp", label: t("connections.form.protocolFtp") },
                  { value: "webdav", label: t("connections.form.protocolWebdav") },
                  { value: "web", label: t("connections.form.protocolWeb") },
                  { value: "database", label: t("database.form.protocol") },
                  { value: "vnc", label: t("connections.form.protocolVnc") },
                  { value: "rdp", label: t("connections.form.protocolRdp") },
                  // Opt-in: greyed out until Telnet hosts are turned on, but a host that already is one keeps it.
                  {
                    value: "telnet",
                    label: t("connections.form.protocolTelnet"),
                    ...(telnetOn || initial?.connection_type === "telnet" ? {} : { disabled: true, disabledTitle: t("common.error.telnetDisabled") }),
                  },
                ]}
                onChange={(v) => {
                  markDirty();
                  const next = v as Protocol;
                  setProtocol(next);
                  if (keyFamily(next) !== keyFamily(protocol)) {
                    secretEdits.mark("private_key");
                    setPrivateKey("");
                  }
                  if (next !== "database" && isUnixSocketPath(host)) routeTo(false, "");
                  setUsername((u) => (u === DEFAULT_USERNAME[protocol] ? DEFAULT_USERNAME[next] : u));
                  if (next === "local") {
                    // Keep an existing host's port while Local uses nothing; new hosts start at 0.
                    if (!initial) setPort(0);
                  } else if (next !== "webdav") {
                    const nextPort = defaultPortOf(next, db.engine);
                    setPort((p) => (isWebdav ? nextPort : followDefaultPort(p, nextPort)));
                  }
                }}
              />
            </LockedField>
            {isDb && <DatabaseEngineField engine={db.engine} onChange={changeEngine} />}
            {canSocket && (
              <DatabaseRouteField
                socket={dbSocket}
                onChange={(socket) => {
                  if (socket === dbSocket) return;
                  markDirty();
                  routeTo(socket, socket ? (SOCKET_DEFAULT_PATH[db.engine] ?? "") : "");
                  if (socket) setPort(defaultPortOf("database", db.engine));
                }}
              />
            )}
            {isDb && !isSqlite && !initial && (
              <DrillInRow icon="lucide:database-search" label={t("database.discover.importFromHost")} count={0} onClick={() => setShowImportHost(true)} />
            )}
            {isDb && db.engine === "postgres" && !db.container && (
              <DrillInRow
                icon="lucide:file-key"
                label={t("database.form.pgpassImport")}
                count={0}
                onClick={() => setShowPgpass(true)}
                disabledReason={isMobile ? t("database.form.pgpassDesktopOnly") : undefined}
              />
            )}
            {isSqlite ? (
              <SqlitePathField path={db.sqlite_path ?? ""} onChange={(path) => patchDb({ sqlite_path: path })} field={sqliteField} url={urlPaste} />
            ) : isWebdav ? (
              <div>
                <label className={formLabelClass} style={formLabelStyle}>{t("connections.form.webdavUrl")} <span className="text-(--t-accent)">*</span></label>
                <input
                  className={formInputClass}
                  style={formInputStyle}
                  value={webdavUrl}
                  onChange={(e) => { markDirty(); setWebdavUrl(e.target.value); }}
                  placeholder={t("connections.form.webdavUrlPlaceholder")}
                  inputMode="url"
                  {...formIdentifierProps}
                  {...webdavField.fieldProps}
                />
                <FieldError show={webdavField.invalid} />
                {webdavUrl.trim() !== "" && !webdavTarget && (
                  <p className="mt-1 text-xs text-(--t-status-error)" data-webdav-url-error>{t("connections.form.webdavUrlInvalid")}</p>
                )}
                {webdavTarget && !webdavTarget.secure && (
                  <p className="mt-1 text-xs text-(--t-status-warning)" data-webdav-plaintext>{t("connections.form.webdavPlaintextWarning")}</p>
                )}
              </div>
            ) : isDb && db.container ? (
              <DatabaseContainerField container={db.container} />
            ) : dbSocket ? (
              <DatabaseSocketField engine={db.engine} path={host} onChange={(path) => { markDirty(); setHost(path); }} hasJumpHost={jumpHosts.length > 0} autoFocus={socketTyped} />
            ) : isLocal ? (
              <div className="space-y-3">
                <div>
                  <label className={formLabelClass} style={formLabelStyle}>{t("connections.form.localShell")}</label>
                  <FormSelect
                    value={localShell}
                    title={t("connections.form.localShell")}
                    options={[
                      { value: "", label: t("connections.form.localDefaultShell") },
                      ...localShells.map((s) => ({ value: s.path, label: s.name })),
                      ...(localShell && !localShells.some((s) => s.path === localShell)
                        ? [{ value: localShell, label: localShell }]
                        : []),
                    ]}
                    onChange={(v) => { markDirty(); setLocalShell(v); }}
                  />
                </div>
                <OptionalField
                  label={t("connections.form.localCwd")}
                  hint={t("connections.form.localCwdHint")}
                  value={localCwd}
                  placeholder="~"
                  onChange={(v) => { markDirty(); setLocalCwd(v); }}
                />
                <OptionalField
                  label={t("connections.form.localStartupCommand")}
                  hint={t("connections.form.localStartupCommandHint")}
                  value={localStartupCommand}
                  placeholder="tmux attach -t first || tmux new -s first"
                  onChange={(v) => { markDirty(); setLocalStartupCommand(v); }}
                />
                <DrillInRow icon="lucide:file-terminal" label={t("connections.common.environmentVariables")} count={envVars.length} onClick={() => setShowEnvVars(true)} />
              </div>
            ) : (
              <div className="flex gap-2.5">
                <LockedField className="flex-1" label={<>{t("connections.form.hostIp")} <span className="text-(--t-accent)">*</span></>} locked={locks("host")}>
                  <input
                    className={formInputClass}
                    style={formInputStyle}
                    value={host}
                    onChange={(e) => {
                      if (isDb && urlPaste.tookChange(host, e.target.value)) return;
                      markDirty();
                      applyHostInput(e.target.value);
                    }}
                    onPaste={isDb ? urlPaste.onPaste : undefined}
                    placeholder={isDb ? t("database.form.hostPlaceholder") : t("connections.form.hostPlaceholder")}
                    autoFocus={!initial && !hideChrome}
                    inputMode="url"
                    {...formIdentifierProps}
                    {...hostField.fieldProps}
                  />
                  <FieldError show={hostField.invalid} />
                  {isDb && <ConnectionUrlError url={urlPaste} />}
                </LockedField>
                <LockedField className="w-20" label={<>{t("connections.common.port")} <span className="text-(--t-accent)">*</span></>} locked={locks("port")}>
                  <input
                    className={formInputClass}
                    style={{ ...formInputStyle, MozAppearance: "textfield" }}
                    value={port}
                    placeholder={String(defaultPortOf(protocol, db.engine))}
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => {
                      const raw = e.target.value.replace(/\D/g, "");
                      markDirty();
                      setPort(raw === "" ? "" : Math.min(65535, Math.max(1, Number(raw))));
                    }}
                  />
                </LockedField>
              </div>
            )}
            {isWeb && (
              <SettingRow icon="lucide:shield" label={t("connections.form.httpsToggle")}>
                <Toggle
                  checked={webSecure}
                  onChange={(v) => {
                    markDirty();
                    setWebSecure(v);
                    setPort((p) => (p === webDefaultPort(!v) ? webDefaultPort(v) : p));
                  }}
                />
              </SettingRow>
            )}
            {isWebdav && proxyFields}
            {desktop && (
              <>
                <SettingRow icon="lucide:eye" label={t("connections.form.desktopViewOnly")} hint={t("connections.form.desktopViewOnlyHint")}>
                  <Toggle checked={viewOnly} onChange={(v) => { markDirty(); setViewOnly(v); }} />
                </SettingRow>
                {desktop === "rdp" && (
                  <>
                    <OptionalField
                      label={t("connections.form.rdpGateway")}
                      hint={t("connections.form.rdpGatewayHint")}
                      value={gateway}
                      placeholder="gateway.corp.example.com"
                      onChange={(v) => { markDirty(); setGateway(v); }}
                    />
                    {viaGateway && (
                      <div>
                        <label className={formLabelClass} style={formLabelStyle}>{t("connections.form.rdpGatewaySignIn")}</label>
                        <IdentitySelector
                          value={gatewayIdentityId}
                          identities={relevantIdentities}
                          none={{ label: t("connections.form.rdpGatewaySameAsHost"), icon: "lucide:monitor" }}
                          blockedReason={gatewayIdentityBlocked}
                          onChange={(id) => { markDirty(); setGatewayIdentityId(id); }}
                          onGoToKeychain={() => setActiveNav("keychain")}
                        />
                      </div>
                    )}
                  </>
                )}
                <GreyedGroup reason={viaGateway ? t("connections.form.rdpGatewayRouteOff") : undefined}>
                  {chainingRow}
                  {knockRow}
                  {proxyFields}
                </GreyedGroup>
                {wakeOnLanRow}
              </>
            )}
            {isTelnet && (
              <>
                <p className="text-xs text-(--t-status-warning)" data-telnet-plaintext>{t("connections.form.telnetPlaintextWarning")}</p>
                {!telnetOn && <p className="text-xs text-(--t-status-error)" data-telnet-off>{t("common.error.telnetDisabled")}</p>}
                {chainingRow}
                {knockRow}
                {proxyFields}
                {wakeOnLanRow}
                <LoginScriptsRow field={loginScripts} />
                <EncodingSelector
                  value={hostCommands.terminalEncoding}
                  onChange={(v) => { markDirty(); hostCommands.setTerminalEncoding(v); }}
                />
                <LocalEchoSelector value={localEcho} onChange={(v) => { markDirty(); setLocalEcho(v); }} />
              </>
            )}
            {isDb && !isSqlite && (
              <>
                <DatabaseNameField value={db.database ?? ""} onChange={(v) => patchDb({ database: v })} />
                <DatabaseShownField settings={db} onChange={patchDb} />
                {chainingRow}
              </>
            )}
            {!fileOnly && (<>
            <AdvancedDisclosure
              open={showAdvanced}
              onToggle={() => setShowAdvanced((v) => !v)}
              hasValues={!!(jumpHosts.length > 0 || envVars.length > 0 || hostCommandFieldsSet(hostCommands) || loginScripts.scripts.length > 0 || agentForwarding || legacyAlgorithms || pingDisabled || shareConnection || shellIntegration || keepalivePreset || authTimeoutSecs || detectedPorts || persistSession || proxyOverride || portKnock.enabled || netbird || wakeOnLan)}
            >
                {chainingRow}
                {knockRow}
                <DrillInRow icon="lucide:bird" label={t("connections.netbird.title")} count={netbird ? 1 : 0} onClick={() => setShowNetbird(true)} />
                {wakeOnLanRow}
                <DrillInRow icon="lucide:file-terminal" label={t("connections.common.environmentVariables")} count={envVars.length} onClick={() => setShowEnvVars(true)} />
                <HostCommandFields connectionId={initial?.id} fields={hostCommands} markDirty={markDirty} />
                {protocol === "ssh" && <LoginScriptsRow field={loginScripts} />}
                <SettingRow icon="lucide:key-round" label={t("connections.form.agentForwarding")}>
                  <Toggle checked={agentForwarding} onChange={(v) => { markDirty(); setAgentForwarding(v); }} />
                </SettingRow>
                <SettingRow
                  icon="lucide:cable"
                  label={t("connections.form.shareConnection")}
                  hint={t("connections.form.shareConnectionHint")}
                >
                  <Toggle checked={shareConnection} onChange={(v) => { markDirty(); setShareConnection(v); }} />
                </SettingRow>
                <SettingRow
                  icon="lucide:shield-alert"
                  label={t("connections.form.legacyAlgorithms")}
                  title={t("connections.form.legacyAlgorithmsTooltip")}
                >
                  <Toggle checked={legacyAlgorithms} onChange={(v) => { markDirty(); setLegacyAlgorithms(v); }} />
                </SettingRow>
                <OverrideRow
                  icon="lucide:terminal"
                  label={t("connections.form.shellIntegration")}
                  locked={shellLock.locked}
                  value={shellIntegration}
                  options={shellIntegrationOptions}
                  onChange={(v) => { markDirty(); setShellIntegration(v as "" | "on" | "off"); }}
                />
                <OverrideRow
                  icon="lucide:heart-pulse"
                  label={t("connections.form.keepalive")}
                  locked={keepalive.locked}
                  note={keepalive.note}
                  value={keepalive.hostValue(keepalivePreset)}
                  options={keepalive.withInherit(globalKeepalive)}
                  onChange={(v) => { markDirty(); setKeepalivePreset(v as KeepalivePreset | ""); }}
                />
                <OverrideRow
                  icon="lucide:arrow-left-right"
                  label={t("settings.portForwarding.detectedPorts.title")}
                  locked={detectedPortsSelect.locked}
                  note={detectedPortsSelect.note}
                  value={detectedPortsSelect.hostValue(detectedPorts)}
                  options={detectedPortsSelect.withInherit(globalDetectedPorts)}
                  onChange={(v) => { markDirty(); setDetectedPorts(v as DetectedPortsMode | ""); }}
                />
                {detectedPortsSelect.hostValue(detectedPorts) === "selected" && (
                  <SettingRow
                    icon="lucide:list-checks"
                    label={t("settings.portForwarding.forwardPorts.title")}
                    hint={t("settings.portForwarding.forwardPorts.hint")}
                    locked={forwardPortsLock.locked}
                  >
                    <PortListInput
                      label={t("settings.portForwarding.forwardPorts.title")}
                      className="w-44"
                      value={forwardPortsLock.locked ? "" : forwardPorts}
                      placeholder={globalForwardPorts}
                      onChange={(v) => { markDirty(); setForwardPorts(v); }}
                    />
                  </SettingRow>
                )}
                <SettingRow
                  icon="lucide:timer"
                  label={t("connections.form.authTimeout")}
                  hint={t("connections.form.authTimeoutHint")}
                  locked={authTimeoutLock.locked}
                  note={authTimeoutRange && <RangeNote range={authTimeoutRange} unit=" s" />}
                >
                  <input
                    type="number"
                    aria-label={t("connections.form.authTimeout")}
                    min={authTimeoutRange?.min ?? MIN_AUTH_TIMEOUT_SECS}
                    max={authTimeoutRange?.max ?? MAX_AUTH_TIMEOUT_SECS}
                    step={1}
                    value={authTimeoutLock.locked ? "" : authTimeoutSecs}
                    placeholder={t("connections.form.authTimeoutInherit", { seconds: globalAuthTimeout })}
                    onChange={(e) => { markDirty(); setAuthTimeoutSecs(e.target.value); }}
                    className="form-input w-32 px-2 py-1 rounded-lg text-sm text-right outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
                  />
                </SettingRow>
                {proxyFields}
                <div>
                  <OverrideRow
                    icon="lucide:layers"
                    label={t("connections.form.persistentSession")}
                    locked={persistLock.locked}
                    value={persistSession}
                    options={persistOptions}
                    onChange={(v) => { markDirty(); setPersistSession(v as "" | "on" | "off"); }}
                  />
                  <MuxStatus connectionId={initial?.id} persistOn={persistSession === "" ? globalPersist : persistSession === "on"} />
                </div>

            </AdvancedDisclosure>
            </>)}
          </FormSection>

          {isDb && !isSqlite && !dbSocket && (
            <DatabaseTlsSection
              settings={db}
              onChange={patchDb}
              onOpenCa={() => setShowCa(true)}
              onOpenClientCert={() => setShowClientCert(true)}
            />
          )}

          {!isWeb && !isSqlite && !isLocal && (
          <FormSection label={usesIdentity ? t("connections.form.sectionIdentity") : t("connections.form.sectionCredentials")}>
            {usesIdentity && (
            <LockedField
              label={<>{t("connections.form.keychainIdentity")}{isTeamHost && <span className="font-normal text-(--t-text-dim)"> · {t("connections.form.sharedWithTeam")}</span>}</>}
              locked={locks("identity_id")}
            >
              <IdentitySelector
                value={identityId}
                identities={relevantIdentities}
                blockedReason={identityBlocked}
                onChange={(id) => { markDirty(); setIdentityId(id); }}
                onGoToKeychain={() => setActiveNav("keychain")}
              />
              {identityId && protocol === "ssh" && !isMobile && !locks("identity_id") && (
                <p className="mt-1 text-xs text-(--t-text-dim)">{t("connections.sshAgent.identityHint")}</p>
              )}
            </LockedField>
            )}

            {(!usesIdentity || !identityId) && (
              <>
                <LockedField
                  label={isVnc || isTelnet ? <OptionalLabel label={t("connections.common.username")} optional={t("connections.form.optional")} /> : t("connections.common.username")}
                  locked={locks("username")}
                >
                  <input
                    className={formInputClass}
                    style={formInputStyle}
                    value={username}
                    onChange={(e) => { markDirty(); setUsername(e.target.value); }}
                    placeholder={DEFAULT_USERNAME[protocol]}
                    {...formIdentifierProps}
                  />
                  {isVnc && <p className="mt-1 text-xs text-(--t-text-dim)">{t("connections.form.vncUsernameHint")}</p>}
                  {isTelnet && <p className="mt-1 text-xs text-(--t-text-dim)">{t(loginScripts.answers ? "connections.form.telnetLoginReplaced" : "connections.form.telnetLoginHint")}</p>}
                </LockedField>

                {!secretsHidden && (
                <div>
                  <label className={formLabelClass} style={formLabelStyle}>{t("connections.common.password")}</label>
                  <SecretInput
                    value={password}
                    onChange={(v) => { markDirty(); secretEdits.mark("password"); setPassword(v); }}
                    placeholder="••••••••"
                    show={showPassword}
                    onToggleShow={handleTogglePassword}
                  />
                </div>
                )}

                {!secretsHidden && !fileOnly && (
                  <TotpFields {...totp.fieldProps(markDirty)} />
                )}

                {isFtp && (
                  <SettingRow icon="lucide:shield" label={t("connections.form.ftpsToggle")}>
                    <Toggle checked={ftpSecure} onChange={(v) => { markDirty(); setFtpSecure(v); }} />
                  </SettingRow>
                )}
                {isFtp && (
                  <SettingRow icon="lucide:user-x" label={t("connections.form.anonymousLogin")}>
                    <Toggle checked={username === "anonymous"} onChange={(v) => { markDirty(); setUsername(v ? "anonymous" : ""); }} />
                  </SettingRow>
                )}

                {!fileOnly && (
                <div>
                  <LockedField label={t("connections.common.privateKey")} locked={locks("key_id")}>
                  <KeySelector
                    value={keyId}
                    keys={relevantKeys}
                    onChange={(id) => { markDirty(); setAgentLogin(undefined); setKeyId(id); if (id) { secretEdits.discard("private_key"); setPrivateKey(""); } }}
                    onGoToKeychain={() => setActiveNav("keychain")}
                    agent={protocol === "ssh" && (!isMobile || agentLogin) ? {
                      chosen: !!agentLogin,
                      onChoose: () => { markDirty(); setKeyId(null); setAgentLogin((current) => current ?? {}); },
                    } : undefined}
                  />
                  {agentLogin && protocol === "ssh" && (
                    <AgentKeyField value={agentLogin} onChange={(v) => { markDirty(); setAgentLogin(v); }} />
                  )}
                  </LockedField>
                  {typedKey && !secretsHidden && !locks("key_id") && (
                    <>
                      <textarea
                        className={`${formInputClass} font-mono text-xs h-28 resize-none mt-2`}
                        style={formInputStyle}
                        value={privateKey}
                        onChange={(e) => { markDirty(); secretEdits.mark("private_key"); setPrivateKey(e.target.value); }}
                        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;..."
                        {...formIdentifierProps}
                      />
                      <SecurityKeyError privateKey={privateKey} />
                      <div className="mt-2">
                        <label className={formLabelClass} style={formLabelStyle}>
                          <OptionalLabel label={t("connections.form.passphrase")} optional={t("connections.form.optional")} />
                        </label>
                        <SecretInput
                          value={passphrase}
                          onChange={(v) => { markDirty(); secretEdits.mark("passphrase"); setPassphrase(v); }}
                          placeholder={t("connections.form.keyPassphrasePlaceholder")}
                          show={showPassphrase}
                          onToggleShow={() => setShowPassphrase((v) => !v)}
                          autoComplete="new-password"
                        />
                      </div>
                    </>
                  )}
                </div>
                )}
              </>
            )}

            {identityId && selectedIdentity && (
              <div
                className="flex items-center gap-3 px-3 py-2 rounded-lg bg-(--t-bg-base) border border-(--t-border)"
              >
                <Icon icon="lucide:user" width={14} className="text-(--t-text-dim)" />
                <div>
                  <p className="text-xs font-medium text-(--t-text-primary)">
                    {selectedIdentity.username}
                  </p>
                  <p className="text-xs text-(--t-text-dim)">
                    {selectedIdentity.key_id ? t("connections.common.sshKey") : t("connections.common.password")}
                  </p>
                </div>
              </div>
            )}

            {desktop === "rdp" && (
              <>
                <OptionalField
                  label={t("connections.form.rdpDomain")}
                  hint={t("connections.form.rdpDomainHint")}
                  value={domain}
                  onChange={(v) => { markDirty(); setDomain(v); }}
                />
                <OptionalField
                  label={t("connections.form.rdpKdc")}
                  hint={t("connections.form.rdpKdcHint")}
                  value={kdc}
                  placeholder="dc1.corp.example.com"
                  onChange={(v) => { markDirty(); setKdc(v); }}
                />
              </>
            )}

            {initial && usesIdentity && <YouConnectAsRow connection={initial} credential={credential} />}

            {!secretsHidden && !fileOnly && <SudoPasswordFields {...sudo.fieldProps(markDirty)} />}
          </FormSection>
          )}

          {isDb && <DatabaseSafetySection settings={db} onChange={patchDb} />}

          <FormSection label={t("connections.common.general")}>
            <div>
              <label className={formLabelClass} style={formLabelStyle}>{t("connections.common.labelField")}</label>
              <div ref={iconRowRef} className="relative flex gap-2.5">
                <IconTileButton
                  icon={visibleIcon ? getConnectionIcon(visibleIcon) : "lucide:server"}
                  base={visibleIcon ? getConnectionIconColor(visibleIcon) : undefined}
                  title={visibleIcon ? t("connections.form.changeIconWithLabel", { label: getConnectionIconLabel(visibleIcon) }) : t("connections.form.changeIcon")}
                  ariaLabel={t("connections.form.changeIconAriaLabel")}
                  onClick={() => setShowDistroPicker((v) => !v)}
                />
                <input
                  className={formInputClass}
                  style={formInputStyle}
                  value={name}
                  onChange={(e) => { markDirty(); setName(e.target.value); }}
                  placeholder={t("connections.form.namePlaceholder")}
                />
                <DistroIconPicker
                  open={showDistroPicker}
                  onClose={() => setShowDistroPicker(false)}
                  anchorRef={iconRowRef}
                  selectedIcon={visibleIcon}
                  onPick={(id) => { applyIcon(id); }}
                  detectingDistro={detectingDistro}
                  distroError={distroError}
                  distroRefusedCommand={distroRefusedCommand}
                  onDetectDistro={() => void detectDistroFromForm()}
                  canDetect={!fileOnly && !!(host.trim() && username.trim())}
                />
              </div>
            </div>
            <TagsAndFolderFields
              shell={shell}
              tPrefix="connections.common"
              folderType="connection"
              tags={tags}
              onChangeTags={setTags}
              markDirty={markDirty}
            />
          </FormSection>
          </ReadOnlyFields>

          <NotesSection value={notes} onChange={(v) => { markDirty(); setNotes(v); }} readOnly={readOnly} />
          {initial && <PermissionsSection objectId={initial.id} vaultId={initial.vault_id} type="connection" />}
        </div>
      </div>
      {!hideChrome && (
        <div className="shrink-0 px-4 py-3 border-t border-(--t-border) flex gap-2">
          {isDb && (
            <button
              type="button"
              disabled={testing || !readyToSave}
              title={t("database.form.testTitle")}
              onClick={testConnection}
              className={`btn btn-secondary px-3 ${FOOTER_BUTTON}`}
            >
              <Icon icon={testing ? "lucide:loader-circle" : "lucide:plug-zap"} width={14} className={testing ? "animate-spin" : undefined} />
              {t("database.form.test")}
            </button>
          )}
          <button
            type="button"
            disabled={!initial || !canConnect || !onConnect}
            {...reasonTitle(!initial && t("connections.form.connectNeedsHost"))}
            onClick={connectNow}
            className={`btn btn-primary flex-1 ${FOOTER_BUTTON}`}
          >
            <Icon icon={openIcon({ connection_type: protocol })} width={14} />
            {t("common.action.connect")}
          </button>
        </div>
      )}
    </PanelShell>

      <SlideOver open={showChaining}>
        <JumpHostsPanel
          vaultId={hostCommands.vaultId}
          hostId={initial?.id}
          jumpHosts={jumpHosts}
          onChange={(updated) => { markDirty(); setJumpHosts(updated); }}
          onBack={() => setShowChaining(false)}
        />
      </SlideOver>

      <SlideOver open={showImportHost}>
        {showImportHost && (
          <HostPickerPanel
            sshOnly
            onBack={() => setShowImportHost(false)}
            onPick={(choice) => {
              if (choice.kind !== "remote") return;
              setShowImportHost(false);
              openDatabaseDiscovery(choice.connection.id, onClose);
            }}
          />
        )}
      </SlideOver>

      <SlideOver open={showCa}>
        <DatabaseCaPanel
          value={db.ca_pem}
          onChange={(ca_pem) => patchDb({ ca_pem })}
          onBack={() => setShowCa(false)}
        />
      </SlideOver>

      <SlideOver open={showClientCert}>
        <DatabaseClientCertPanel
          cert={db.client_cert_pem}
          onCertChange={(client_cert_pem) => patchDb({ client_cert_pem })}
          privateKey={secretsHidden ? undefined : privateKey}
          onKeyChange={(key) => { markDirty(); secretEdits.mark("private_key"); setPrivateKey(key ?? ""); }}
          onBack={() => setShowClientCert(false)}
        />
      </SlideOver>

      <SlideOver open={showPgpass}>
        {showPgpass && (
          <PgpassPanel
            socketPath={dbSocket ? host : undefined}
            onBack={() => setShowPgpass(false)}
            onPick={(c) => { setShowPgpass(false); applyConnection(c); }}
          />
        )}
      </SlideOver>

      <SlideOver open={showKnock}>
        <PortKnockPanel
          settings={portKnock}
          steps={knockSteps}
          sequenceState={storedSecrets}
          serverTooOld={knockServerTooOld}
          onSettingsChange={(next) => { markDirty(); setPortKnock(next); }}
          onStepsChange={(next) => { markDirty(); knockTouched.current = true; secretEdits.mark("knock_sequence"); setKnockSteps(next); }}
          effectiveProxyMode={hasProxyCommand ? PROXY_COMMAND_MODE : proxyOverride?.mode ?? globalProxy.mode}
          bastionName={bastionName}
          onBack={() => setShowKnock(false)}
        />
      </SlideOver>

      <SlideOver open={showWakeOnLan}>
        <WakeOnLanPanel
          settings={wakeOnLan}
          viaJumpHosts={jumpHosts.length > 0}
          onChange={(next) => { markDirty(); setWakeOnLan(next); }}
          onBack={() => setShowWakeOnLan(false)}
        />
      </SlideOver>

      <SlideOver open={showNetbird}>
        <NetbirdPanel
          settings={netbird}
          onChange={(next) => { markDirty(); setNetbird(next); }}
          onBack={() => setShowNetbird(false)}
        />
      </SlideOver>

      <LoginScriptsSlideOver field={loginScripts} protocol={isTelnet ? "telnet" : "ssh"} storedSecrets={storedSecrets} markDirty={markDirty} />

      <SlideOver open={showEnvVars}>
        <EnvVarsPanel
          envVars={envVars}
          onChange={(updated) => { markDirty(); setEnvVars(updated); }}
          onBack={() => setShowEnvVars(false)}
        />
      </SlideOver>
    </div>
  );
});

const ConnectionForm = withEditAccess("connection", (p: Props & RefAttributes<ConnectionFormHandle>) => p.initial, ConnectionFormEditor);

export default ConnectionForm;
export type { ConnectionFormHandle };

function OptionalField({ label, hint, value, placeholder, onChange }: { label: string; hint: string; value: string; placeholder?: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <div>
      <label className={formLabelClass} style={formLabelStyle}>
        <OptionalLabel label={label} optional={t("connections.form.optional")} />
      </label>
      <input
        className={formInputClass}
        style={formInputStyle}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        {...formIdentifierProps}
      />
      <p className="mt-1 text-xs text-(--t-text-dim)">{hint}</p>
    </div>
  );
}
