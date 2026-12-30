// Pure data, no zustand: `settingKeys.ts` needs only TOGGLE_DEFS to build
// SETTING_KEYS, and importing the store for that pulled the whole zustand
// module into any test that partially mocks toggleSettingsStore (e.g. via
// `vi.mock` returning a subset), breaking on missing exports at collection
// time. Consumers that only need the definitions import from here instead,
// so a store mock can never break them.

import type { SettingsSection } from "./uiStore";

export interface ToggleDef {
  /** i18n key resolving to the display label, translated at render time */
  labelKey: string;
  icon: string;
  /** Must be the section that renders it: omnisearch and `setting_list` both report it. */
  section: SettingsSection;
  keywords: string[];
  default: boolean;
  androidOnly?: boolean;
}

/**
 * Single source of truth for every boolean toggle setting.
 * Adding a new setting here is the only change required — no edits to
 * OmniSearch, useToggleSettings, or any UI file.
 *
 * `label` is NOT stored here as a literal string — it's an i18n
 * key resolved via t() at render time (see useToggleSettings.ts). The `id`
 * (object key) and `keywords` stay literal English since the id is
 * value-matched for persistence and keywords are search-only, not rendered.
 */
export const TOGGLE_DEFS = {
  "cursor-blink": {
    labelKey: "settings.toggleDefs.cursorBlink.label",
    icon: "lucide:text-cursor",
    section: "terminal",
    keywords: ["cursor", "blink", "terminal", "caret"],
    default: true,
  },
  "scroll-minimap": {
    labelKey: "settings.toggleDefs.scrollMinimap.label",
    icon: "lucide:panel-right",
    section: "terminal",
    keywords: ["minimap", "scrollbar", "terminal", "map"],
    default: true,
  },
  "select-to-copy": {
    labelKey: "settings.toggleDefs.selectToCopy.label",
    icon: "lucide:clipboard-check",
    section: "terminal",
    keywords: ["copy", "select", "clipboard", "terminal", "auto"],
    default: true,
  },
  "drag-selects-text": {
    labelKey: "settings.toggleDefs.dragSelectsText.label",
    icon: "lucide:text-select",
    section: "terminal",
    keywords: ["select", "drag", "mouse", "tmux", "copy", "terminal", "reporting"],
    default: true,
  },
  "group-tabs-by-host": {
    labelKey: "settings.toggleDefs.groupTabsByHost.label",
    icon: "lucide:layers",
    section: "appearance",
    keywords: ["tabs", "group", "stack", "host", "sessions", "titlebar"],
    default: false,
  },
  "side-tabs": {
    labelKey: "settings.toggleDefs.sideTabs.label",
    icon: "lucide:panel-left",
    section: "appearance",
    keywords: ["tabs", "side", "vertical", "left", "sidebar", "titlebar", "layout"],
    default: false,
  },
  "tab-number": {
    labelKey: "settings.toggleDefs.tabNumber.label",
    icon: "lucide:list-ordered",
    section: "appearance",
    keywords: ["tabs", "number", "index", "titlebar", "position"],
    default: false,
  },
  "host-tree": {
    labelKey: "settings.toggleDefs.hostTree.label",
    icon: "lucide:folder-tree",
    section: "appearance",
    keywords: ["hosts", "tree", "folders", "panel", "left", "sidebar", "sessions", "layout"],
    default: false,
  },
  "database-compact-rows": {
    labelKey: "settings.toggleDefs.databaseCompactRows.label",
    icon: "lucide:rows-4",
    section: "appearance",
    keywords: ["database", "table", "rows", "density", "compact", "grid"],
    default: false,
  },
  "database-alternate-rows": {
    labelKey: "settings.toggleDefs.databaseAlternateRows.label",
    icon: "lucide:rows-3",
    section: "appearance",
    keywords: ["database", "table", "rows", "zebra", "stripes", "alternate", "grid"],
    default: true,
  },
  "ignore-bracketed-paste": {
    labelKey: "settings.toggleDefs.ignoreBracketedPaste.label",
    icon: "lucide:clipboard-x",
    section: "terminal",
    keywords: ["paste", "bracketed", "clipboard", "terminal", "sudo", "garbage", "200~"],
    default: false,
  },
  "command-history": {
    labelKey: "settings.toggleDefs.commandHistory.label",
    icon: "lucide:history",
    section: "terminal",
    keywords: ["history", "command", "record", "remember", "typed", "password", "privacy", "terminal"],
    default: true,
  },
  "collapse-snippet-folders": {
    labelKey: "settings.toggleDefs.collapseSnippetFolders.label",
    icon: "lucide:fold-vertical",
    section: "terminal",
    keywords: ["snippets", "folders", "collapse", "expand", "sidebar", "panel", "terminal"],
    default: false,
  },
  "paste-image-as-path": {
    labelKey: "settings.toggleDefs.pasteImageAsPath.label",
    icon: "lucide:image-up",
    section: "terminal",
    keywords: ["paste", "image", "screenshot", "clipboard", "upload", "claude", "terminal", "ssh"],
    default: true,
  },
  "ctrl-copy-paste-to-terminal": {
    labelKey: "settings.toggleDefs.ctrlCopyPasteToTerminal.label",
    icon: "lucide:keyboard",
    section: "terminal",
    keywords: ["ctrl", "copy", "paste", "interrupt", "vim", "visual block", "shortcut", "terminal", "clipboard"],
    default: false,
  },
  "volume-down-ctrl": {
    labelKey: "settings.toggleDefs.volumeDownCtrl.label",
    icon: "lucide:volume-1",
    section: "terminal",
    keywords: ["volume", "ctrl", "control", "modifier", "button", "hardware", "termux", "android", "keyboard"],
    default: false,
    androidOnly: true,
  },
  "keyword-highlight": {
    labelKey: "settings.toggleDefs.keywordHighlight.label",
    icon: "lucide:highlighter",
    section: "terminal",
    keywords: ["keyword", "highlight", "color", "colour", "error", "warning", "output", "terminal"],
    default: true,
  },
  "forwarding-notifications": {
    labelKey: "settings.toggleDefs.forwardingNotifications.label",
    icon: "lucide:bell",
    section: "portForwarding",
    keywords: ["notification", "alert", "forward", "port", "notify"],
    default: false,
  },
  "sftp-tar": {
    labelKey: "settings.toggleDefs.sftpTar.label",
    icon: "lucide:package",
    section: "sftp",
    keywords: ["sftp", "transfer", "tar", "compress", "file", "fast"],
    default: true,
  },
  "sftp-autorefresh": {
    labelKey: "settings.toggleDefs.sftpAutoRefresh.label",
    icon: "lucide:folder-sync",
    section: "sftp",
    keywords: ["sftp", "refresh", "auto", "file", "panel", "reload"],
    default: true,
  },
  "reachability": {
    labelKey: "settings.toggleDefs.reachability.label",
    icon: "lucide:radio-tower",
    section: "hosts",
    keywords: ["ping", "reachability", "status", "check", "connectivity", "dot", "latency"],
    default: true,
  },
  "telnet": {
    labelKey: "settings.toggleDefs.telnet.label",
    icon: "lucide:cable",
    section: "hosts",
    keywords: ["telnet", "plaintext", "unencrypted", "legacy", "olt", "switch", "router", "network"],
    default: false,
  },
  "team-presence": {
    labelKey: "settings.toggleDefs.teamPresence.label",
    icon: "lucide:user-check",
    section: "hosts",
    keywords: ["presence", "team", "avatar", "share", "online", "activity"],
    default: true,
  },
  "shell-integration": {
    labelKey: "settings.toggleDefs.shellIntegration.label",
    icon: "lucide:terminal",
    section: "hosts",
    keywords: ["shell", "integration", "osc", "prompt", "cwd", "directory", "motd", "command"],
    default: true,
  },
  "persistent-sessions": {
    labelKey: "settings.toggleDefs.persistentSessions.label",
    icon: "lucide:history",
    section: "hosts",
    keywords: ["persistent", "session", "tmux", "screen", "reconnect", "survive", "resume", "sleep", "reattach", "keep alive"],
    default: true,
  },
  "tmux-auto-update": {
    labelKey: "settings.toggleDefs.tmuxAutoUpdate.label",
    icon: "lucide:refresh-cw",
    section: "hosts",
    keywords: ["tmux", "update", "automatic", "multiplexer"],
    default: true,
  },
  "detached-session-ttl": {
    labelKey: "settings.toggleDefs.detachedSessionTtl.label",
    icon: "lucide:timer",
    section: "hosts",
    keywords: ["ttl", "idle", "detached", "timeout", "tmux", "close", "expire", "cleanup"],
    default: true,
  },
  "restore-workspace": {
    labelKey: "settings.toggleDefs.restoreWorkspace.label",
    icon: "lucide:archive-restore",
    section: "hosts",
    keywords: ["restore", "workspace", "startup", "launch", "tabs", "resume", "reopen", "session"],
    default: true,
  },
  "cross-device-sessions": {
    labelKey: "settings.toggleDefs.crossDeviceSessions.label",
    icon: "lucide:monitor-smartphone",
    section: "hosts",
    keywords: ["cross", "device", "join", "shared", "continue", "mirror", "session", "remote", "tmux", "persistent"],
    default: true,
  },
  "changelog-popup": {
    labelKey: "settings.toggleDefs.changelogPopup.label",
    icon: "lucide:megaphone",
    section: "about",
    keywords: ["changelog", "popup", "release", "notes", "whats new", "update", "version"],
    default: true,
  },
  "plugin-install-review": {
    labelKey: "settings.toggleDefs.pluginInstallReview.label",
    icon: "lucide:shield-check",
    section: "plugins",
    keywords: ["plugin", "permission", "install", "review", "consent", "disclosure", "security"],
    default: true,
  },
  "mcp-server": {
    labelKey: "settings.toggleDefs.mcpServer.label",
    icon: "lucide:plug",
    section: "integrations",
    keywords: ["mcp", "claude", "agent", "server", "socket", "integration"],
    default: false,
  },
  "password-manager-changes": {
    labelKey: "settings.toggleDefs.passwordManagerChanges.label",
    icon: "lucide:key-square",
    section: "integrations",
    keywords: ["password manager", "1password", "bitwarden", "import", "changes", "sync"],
    default: true,
  },
} as const satisfies Record<string, ToggleDef>;

export type ToggleId = keyof typeof TOGGLE_DEFS;
