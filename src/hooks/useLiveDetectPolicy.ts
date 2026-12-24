import { useEffect } from "react";
import { setDetectPolicy } from "@/services/portForwardingTunnels";
import { useConnectionStore } from "@/stores/connectionStore";
import { resolveHostDetectedPorts, resolveHostForwardPorts, useConnectivitySettingsStore } from "@/stores/connectivitySettingsStore";
import { useEnrolledTeamStore } from "@/stores/enrolledTeamStore";
import { usePolicyStore } from "@/stores/policyStore";
import { findConnection, useSessionStore } from "@/stores/sessionStore";
import { useTeamPolicyStore } from "@/stores/teamPolicyStore";

/** Long enough that typing "8080" does not open port 80 on the way. */
export const APPLY_DELAY_MS = 800;

const SETTING_STORES = [useConnectivitySettingsStore, useConnectionStore, usePolicyStore, useTeamPolicyStore, useEnrolledTeamStore];

/** Keeps connected hosts on the detected ports settings as they change. */
export function useLiveDetectPolicy(): void {
  useEffect(() => {
    const applied = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const apply = () => {
      timer = undefined;
      const live = useSessionStore.getState().sessions.filter((s) => s.type === "ssh" && s.status === "connected");
      for (const id of [...applied.keys()]) if (!live.some((s) => s.id === id)) applied.delete(id);
      for (const { id, connectionId } of live) {
        const host = findConnection(connectionId);
        // A team vault still loading: the global setting must not stand in for the host's own.
        if (!host) continue;
        const mode = resolveHostDetectedPorts(host.detected_ports);
        const ports = resolveHostForwardPorts(host);
        const policy = JSON.stringify([mode, ports]);
        if (applied.get(id) === policy) continue;
        applied.set(id, policy);
        setDetectPolicy(id, mode, ports).catch(() => applied.delete(id));
      }
    };
    const onSettings = () => {
      clearTimeout(timer);
      timer = setTimeout(apply, APPLY_DELAY_MS);
    };
    // Sessions change often: they must not keep pushing the timer back.
    const onSessions = () => {
      timer ??= setTimeout(apply, APPLY_DELAY_MS);
    };

    const stops = [...SETTING_STORES.map((store) => store.subscribe(onSettings)), useSessionStore.subscribe(onSessions)];
    onSettings();
    return () => {
      clearTimeout(timer);
      stops.forEach((stop) => stop());
    };
  }, []);
}
