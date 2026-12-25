import { invoke } from "@/lib/invoke";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ActiveTunnel, PortForwardingRule, TunnelType } from "../types";
import type { DetectedPortsMode, PortRange } from "@/utils/detectedPorts";
import { refuseOrThrow, ruleTarget } from "@/services/previewGuard";

export interface PfSessionState {
  tunnels: ActiveTunnel[];
  suppressed_ports: number[];
  /** Listed for the user to forward, not opened automatically. */
  detected_ports: number[];
  /** Null once the host has no live session. */
  detect_mode: DetectedPortsMode | null;
  /** Automatic forwarding is stopped until resumed or the last terminal closes. */
  paused: boolean;
}

export function getPfState(sessionId: string): Promise<PfSessionState> {
  return invoke("pf_get_state", { sessionId });
}

/** Pushed for every terminal of a host whenever its tunnels change. */
export function onPfStateChanged(
  callback: (sessionId: string, state: PfSessionState) => void,
): Promise<UnlistenFn> {
  return listen<PfSessionState & { session_id: string }>("pf-state-changed", ({ payload: { session_id, ...state } }) => callback(session_id, state));
}

export async function openPfTunnel(opts: {
  sessionId: string;
  localPort: number;
  remotePort?: number;
  remoteHost?: string;
  tunnelType?: TunnelType;
  bindHost?: string;
  targetHost?: string;
  ruleId?: string;
  ruleName?: string;
}): Promise<ActiveTunnel> {
  refuseOrThrow(ruleTarget(opts.ruleId));
  return invoke("pf_tunnel_open", {
    sessionId: opts.sessionId,
    localPort: opts.localPort,
    remotePort: opts.remotePort ?? null,
    remoteHost: opts.remoteHost ?? null,
    tunnelType: opts.tunnelType ?? null,
    bindHost: opts.bindHost ?? null,
    targetHost: opts.targetHost ?? null,
    ruleId: opts.ruleId ?? null,
    ruleName: opts.ruleName ?? null,
  });
}

export function openRuleTunnel(sessionId: string, rule: PortForwardingRule): Promise<ActiveTunnel> {
  return openPfTunnel({
    sessionId,
    localPort: rule.local_port,
    remotePort: rule.remote_port,
    remoteHost: rule.remote_host,
    tunnelType: rule.tunnel_type ?? "local",
    bindHost: rule.bind_host ?? "127.0.0.1",
    targetHost: rule.target_host ?? "127.0.0.1",
    ruleId: rule.id,
    ruleName: rule.name,
  });
}

export function closePfTunnel(sessionId: string, tunnelId: string): Promise<void> {
  return invoke("pf_tunnel_close", { sessionId, tunnelId });
}

/** Forwards a detected port, or one the user had stopped. */
export async function forwardDetectedPort(sessionId: string, port: number): Promise<ActiveTunnel> {
  refuseOrThrow();
  return invoke("pf_forward_detected", { sessionId, port });
}

/** Changes the live host only; the saved settings decide the next connect. */
export async function forwardAllPorts(sessionId: string): Promise<void> {
  refuseOrThrow();
  return invoke("pf_forward_all", { sessionId });
}

/** Not guarded: it applies settings already saved. A no-op where the host already follows them. */
export function setDetectPolicy(sessionId: string, detectedPorts: DetectedPortsMode, forwardPorts: PortRange[]): Promise<void> {
  return invoke("pf_set_detect_policy", { sessionId, detectedPorts, forwardPorts });
}

/** Also for the live host only: saved rules and ports forwarded by hand are untouched. */
export async function setForwardingPaused(sessionId: string, paused: boolean): Promise<void> {
  refuseOrThrow();
  return invoke("pf_set_paused", { sessionId, paused });
}
