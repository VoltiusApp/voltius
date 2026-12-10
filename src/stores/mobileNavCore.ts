/** Pure mobile navigation state machine — no React/zustand so it's node-testable. */
import type { KubernetesPodRef, NewObjectPlacement } from "@/types";
import type { SnippetDraft } from "@/stores/snippetStore";

export type MobileTab = "hosts" | "terminal" | "snippets" | "sftp" | "more";

export type MorePage = "keychain" | "port-forwarding" | "known-hosts" | "members" | "logs" | "sessions";

/** Sub-pages of the vault settings page (each one its own stack entry). */
export type VaultSettingsPage = "share" | "members" | "roles" | "security";

export type MobileScreen =
  | { kind: "host-edit"; hostId?: string; placement?: NewObjectPlacement }
  | { kind: "account" }
  | { kind: "snippet-edit"; snippetId?: string; placement?: NewObjectPlacement; draft?: SnippetDraft }
  | { kind: "key-edit"; keyId?: string; mode?: "import" | "generate" }
  | { kind: "identity-edit"; identityId?: string }
  | { kind: "more-page"; page: MorePage }
  /** `vaultId`: a local vault id, or a team id for a team with no local row (as the vault list names it). */
  | { kind: "vault-settings"; vaultId: string; page?: VaultSettingsPage }
  | { kind: "member"; teamId: string; userId: string }
  | { kind: "panel-sftp"; connectionId: string }
  | SessionScreen
  /** A terminal side panel (`useTerminalPanels` id), for the session it was opened from. */
  | { kind: "panel"; section: string; sessionId: string }
  | { kind: "panel-docker-logs"; sessionId: string; containerId: string; containerName: string }
  | { kind: "panel-kubernetes-logs"; sessionId: string; pod: KubernetesPodRef; previous: boolean };

/** A database workspace or a remote desktop: leaving its screen closes its session. */
export type SessionScreen = { kind: "database" | "desktop"; sessionId: string; connectionId: string };

export const isSessionScreen = (s: MobileScreen): s is SessionScreen => s.kind === "database" || s.kind === "desktop";

export type MobileSheet =
  | { kind: "vault-switcher" }
  | { kind: "sync" }
  | { kind: "host-actions"; hostId: string; /** Opened from the host's own edit screen (⋮): no Edit row. */ fromEditor?: boolean }
  | { kind: "snippet-target"; snippetId: string; mode: "insert" | "execute"; preselectSessionId?: string }
  | { kind: "snippet-actions"; snippetId: string }
  | { kind: "snippets"; sessionId?: string }
  | null;

export interface MobileNavState {
  tab: MobileTab;
  /** Push pages rendered above the active tab (host edit, More sub-pages…). */
  stack: MobileScreen[];
  sheet: MobileSheet;
}

export const initialMobileNavState: MobileNavState = { tab: "hosts", stack: [], sheet: null };

/** The sessions whose screen is on `from` but not on `to`: leaving it closes them. */
export const droppedScreenSessions = (from: readonly MobileScreen[], to: readonly MobileScreen[]): string[] =>
  from.flatMap((s) => (isSessionScreen(s) && !to.some((x) => isSessionScreen(x) && x.sessionId === s.sessionId) ? [s.sessionId] : []));

/**
 * Hardware back: close sheet → pop stack → return to hosts tab → unhandled
 * (unhandled lets the system background the app).
 */
export function handleBack(s: MobileNavState): { state: MobileNavState; handled: boolean } {
  if (s.sheet) return { state: { ...s, sheet: null }, handled: true };
  if (s.stack.length > 0) return { state: { ...s, stack: s.stack.slice(0, -1) }, handled: true };
  if (s.tab !== "hosts") return { state: { ...s, tab: "hosts" }, handled: true };
  return { state: s, handled: false };
}
