import type { IdentityPickIssue } from "@/services/credentialPlan";
import type { ReactNode } from "react";
import type { ConnectRetryOverride, KnownHost, NetbirdChallenge, NetbirdSettings, TerminalSession } from "@/types";
import type { BackendErrorCode } from "@/services/backendErrors";
import type { ProxyCommandPrompt } from "@/services/proxyCommandTrust";
import type { LocalHostPrompt } from "@/services/localHostTrust";

export type StepStatus = "pending" | "active" | "done" | "error";

export interface StepConfig {
  id: string;
  label: string;
  /** Listed only once the backend reports it. */
  lazy?: boolean;
}

export interface Step extends StepConfig {
  status: StepStatus;
  detail?: string;
}

export interface StepEvent {
  step: string;
  detail: string;
}

export interface HostKeyConflictEvent {
  session_id: string;
  host: string;
  port: number;
  stored_entries: KnownHost[];
  new_fingerprint: string;
  /** A certificate authority covers this host, but it showed no valid certificate from it. */
  certificate_expected?: boolean;
}

export type HostKeyConflictAction = "add_new" | "replace" | "abort";

export interface ConnectionOverlayProps {
  /** "banner": while a session that was connected auto-reconnects with nothing to ask, show a slim
   *  bar and leave the terminal visible (mobile). Prompts and errors still take the full overlay. */
  variant?: "overlay" | "banner";
  sessionId: string;
  status: "connecting" | "connected" | "error" | "disconnected";
  errorMessage?: string;
  /** Set when the vault, not the host, is why it failed. Outranks errorMessage. */
  errorCode?: BackendErrorCode;
  name: string;
  subtitle?: string;
  icon: string;
  /** Vault the connection belongs to — scopes the identity/key pickers shown in the auth prompt. */
  vaultId?: string;
  connectionId?: string;
  steps: readonly StepConfig[];
  stepEventName: string;
  conflictEventName?: string;
  tailscaleAuth?: TerminalSession["tailscaleAuth"];
  autoOpenCheck?: boolean;
  netbirdChallenge?: NetbirdChallenge;
  /** The host's saved NetBird settings, prefilled when the peer asks for sign-in. */
  netbird?: NetbirdSettings;
  onNetbirdLogin?: (settings: NetbirdSettings) => void;
  className?: string;
  onDismiss?: () => void;
  onRetry?: () => void;
  reconnectWait?: TerminalSession["reconnectWait"];
  /** Cut the auto-reconnect loop's wait short. */
  onRetryNow?: () => void;
  onRetryWithPassphrase?: (passphrase: string, save: boolean) => void;
  /** Retry the connection with auth/username supplied through the overlay. */
  onRetryWithAuth?: (override: ConnectRetryOverride, save: boolean) => void;
  identityPick?: IdentityPickIssue;
  onUseHostCredential?: () => void;
  /** Offered in place of Retry when only legacy algorithms would negotiate. */
  onEnableLegacyAlgorithms?: () => void;
  /** The proxy command this device refused, offered for approval and a retry. */
  proxyCommandPrompt?: ProxyCommandPrompt;
  /** The local host settings this device has not allowed yet, offered for approval and a retry. */
  localHostPrompt?: LocalHostPrompt;
}

export interface DecisionPanelAction {
  label: string;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean;
  /** Closes the tab, so a locked tab greys it out. */
  dismisses?: boolean;
  onClick?: () => void;
}

export interface DecisionPanelProps {
  tone: "warning" | "secure";
  icon: ReactNode;
  title: string;
  description: ReactNode;
  children?: ReactNode;
  actions: DecisionPanelAction[];
}
