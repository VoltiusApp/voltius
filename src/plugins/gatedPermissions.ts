/**
 * Permissions that require explicit, danger-styled user consent at install.
 * Enforcement is upstream at the consent surface (describePermissions + the
 * install/update dialog), NOT by load provenance — a plugin holds a gated perm
 * when the user knowingly consented to it. The runtime `requireGated` only
 * verifies the manifest declared it. The list names which strings are gated;
 * expected to grow over time. Any perm added here should also get a
 * PERMISSION_COPY entry below, else it renders danger-styled but as a bare
 * string with no description.
 */
export const GATED_PERMISSIONS = new Set<string>([
  "terminal:read",
  "terminal:stream",
  "terminal:write",
  "keychain:read",
  "keychain:write",
  "metrics:read",
  "processes:read",
  "processes:manage",
  "docker:read",
  "docker:manage",
  "ports:forward",
  "proxmox:read",
  "proxmox:manage",
  "sftp:read",
  "sftp:write",
  // Any command on any host the user can open: the shell access every other host verb narrows.
  "host:exec",
  // Opening a local terminal tab running an arbitrary executable on this computer.
  "local:exec",
  // Handing a saved connection's private key to a local program as a temp file.
  "local:key",
  "audit",
  "audit:read",
  "mcp:contribute",
  // The user's vaults and folders. Distinct from the singular "vault:read" /
  // "vault:write" above, which are this plugin's own secret storage.
  "vaults:read",
  "vaults:write",
  "folders:read",
  "folders:write",
  "known_hosts:read",
  "known_hosts:write",
  "history:read",
  // Transfer labels are the user's own file paths, and cancelling one destroys
  // in-flight work — the same tier as the sftp:* pair they belong to.
  "transfers:read",
  "transfers:write",
  "health:read",
  // Running a snippet executes the user's own commands on a host — danger tier,
  // above the snippets:read/write pair that only reads and edits the text.
  "snippets:run",
  // Other people. `team:read` exposes colleagues' identities and who holds a
  // vault key; `team:write` removes members and rewrites their roles.
  "team:read",
  "team:write",
  // `sharing:write` streams a live terminal to remote users — the most exposing
  // grant on the list, since everything typed after it is watched.
  "sharing:read",
  "sharing:write",
  // The app's own settings. `settings:write` stays danger: it carries the keys
  // that disarm a safeguard (plugin-install review, vault auto-lock). Distinct
  // from "settings-page", which is a plugin's own UI contribution.
  "settings:read",
  "settings:write",
  // The user's own subscription: tier, trial, seats, billing.
  "account:read",
  // Plugin lifecycle: installing one runs third-party code in this process with
  // host permissions, which is the widest grant on the list. Import/export moves
  // whole vaults; `importexport:read` stays danger because an export bundle
  // carries passwords, private keys and passphrases.
  "plugins:manage",
  "importexport:read",
  "importexport:write",
  // Open database tabs: `database:read` lists them and their schema; `database:query`
  // reads table data, so it stays danger even though it never writes.
  "database:read",
  "database:query",
]);

/**
 * Gated permissions that are NOT danger-styled. Every one of these still requires
 * explicit install consent — they are gated — but they only expose infrastructure
 * inventory and telemetry, and cannot change or destroy anything.
 *
 * The line is what the grant exposes, not whether the verb is a read: `terminal:read`
 * and `keychain:read` stay danger because they read the user's own secrets and
 * content, while these read a container list or a CPU number. Without this split the
 * read tiers were indistinguishable from their `:manage` counterparts in the consent
 * dialog, which defeats the point of offering a lower-risk tier at all.
 *
 * Must stay a subset of GATED_PERMISSIONS (asserted in gatedPermissions.test.ts).
 */
export const NON_DANGER_GATED_PERMISSIONS = new Set<string>([
  "metrics:read",
  "processes:read",
  "docker:read",
  "proxmox:read",
  "vaults:read",
  "folders:read",
  "known_hosts:read",
  "transfers:read",
  "health:read",
  // Membership rosters and the list of already-shared sessions: inventory the
  // user's team already shows them. Their :write halves stay danger.
  "team:read",
  "sharing:read",
  "settings:read",
  "account:read",
  "database:read",
]);

export function isGatedPermission(perm: string): boolean {
  return GATED_PERMISSIONS.has(perm);
}

/** True for a gated permission that is read-only and non-destructive. */
export function isNonDangerGatedPermission(perm: string): boolean {
  return NON_DANGER_GATED_PERMISSIONS.has(perm);
}

export interface PermissionDescriptor {
  perm: string;
  /** Requires explicit install consent. */
  gated: boolean;
  /** Gated AND destructive/secret-exposing. `gated && !danger` is the read-only tier. */
  danger: boolean;
  /** Whether a plain-language copy entry exists (else render the bare perm string). */
  known: boolean;
  /** i18n key for the label; "" when unknown. */
  labelKey: string;
  /** i18n key for the description; "" when unknown. */
  descriptionKey: string;
}

/**
 * Maps a permission string to its i18n copy stem under
 * settings.plugins.permissionModal.permissions.<stem>.{label,description}.
 * Any perm absent here renders as its bare string (still shown, never hidden).
 */
const PERMISSION_COPY: Record<string, string> = {
  "terminal:read": "terminalRead",
  "terminal:stream": "terminalStream",
  "terminal:write": "terminalWrite",
  "keychain:read": "keychainRead",
  "keychain:write": "keychainWrite",
  "metrics:read": "metricsRead",
  "processes:read": "processesRead",
  "processes:manage": "processesManage",
  "docker:read": "dockerRead",
  "docker:manage": "dockerManage",
  "ports:forward": "portsForward",
  "proxmox:read": "proxmoxRead",
  "proxmox:manage": "proxmoxManage",
  "sftp:read": "sftpRead",
  "sftp:write": "sftpWrite",
  "host:exec": "hostExec",
  "local:exec": "localExec",
  "local:key": "localKey",
  "audit": "audit",
  "audit:read": "auditRead",
  "mcp:contribute": "mcpContribute",
  "sessions:read": "sessionsRead",
  "sessions:write": "sessionsWrite",
  "connections:read": "connectionsRead",
  "connections:write": "connectionsWrite",
  "keys:read": "keysRead",
  "keys:write": "keysWrite",
  "identities:read": "identitiesRead",
  "identities:write": "identitiesWrite",
  "snippets:read": "snippetsRead",
  "snippets:write": "snippetsWrite",
  "snippets:run": "snippetsRun",
  "port_forwarding:read": "portForwardingRead",
  "port_forwarding:write": "portForwardingWrite",
  "vault:read": "vaultRead",
  "vault:write": "vaultWrite",
  "vaults:read": "vaultsRead",
  "vaults:write": "vaultsWrite",
  "folders:read": "foldersRead",
  "folders:write": "foldersWrite",
  "known_hosts:read": "knownHostsRead",
  "known_hosts:write": "knownHostsWrite",
  "history:read": "historyRead",
  "transfers:read": "transfersRead",
  "transfers:write": "transfersWrite",
  "health:read": "healthRead",
  "sync:read": "syncRead",
  "sync:write": "syncWrite",
  "panes:read": "panesRead",
  "panes:write": "panesWrite",
  "team:read": "teamRead",
  "team:write": "teamWrite",
  "sharing:read": "sharingRead",
  "sharing:write": "sharingWrite",
  "settings:read": "settingsRead",
  "settings:write": "settingsWrite",
  "account:read": "accountRead",
  "plugins:manage": "pluginsManage",
  "importexport:read": "importExportRead",
  "importexport:write": "importExportWrite",
  "database:read": "databaseRead",
  "database:query": "databaseQuery",
  storage: "storage",
  http: "http",
  "crypto:derive": "cryptoDerive",
  fs: "fs",
  ui: "ui",
  notifications: "notifications",
  "settings-page": "settingsPage",
  "right-panel": "rightPanel",
  "global-panel": "globalPanel",
  themes: "themes",
  "omni-commands": "omniCommands",
  "ui-contributions": "uiContributions",
};

const COPY_ROOT = "settings.plugins.permissionModal.permissions";

/** Annotate every declared permission for the consent surface. Nothing is filtered. */
export function describePermissions(perms: string[]): PermissionDescriptor[] {
  return perms.map((perm) => {
    const stem = PERMISSION_COPY[perm];
    const gated = isGatedPermission(perm);
    return {
      perm,
      gated,
      danger: gated && !isNonDangerGatedPermission(perm),
      known: stem !== undefined,
      labelKey: stem ? `${COPY_ROOT}.${stem}.label` : "",
      descriptionKey: stem ? `${COPY_ROOT}.${stem}.description` : "",
    };
  });
}

/** True when any declared permission is on the gated tier. */
export function hasGatedPermission(perms: string[]): boolean {
  return perms.some(isGatedPermission);
}

/**
 * Whether the install-consent dialog must be shown. Gated perms are never
 * auto-installable silently: a manifest with any gated perm always prompts,
 * regardless of the plugin-install-review toggle.
 */
export function requiresInstallConsent(perms: string[], reviewEnabled: boolean): boolean {
  return reviewEnabled || hasGatedPermission(perms);
}
