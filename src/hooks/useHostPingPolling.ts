import { useEffect } from "react";
import { useHostPingStore } from "@/stores/hostPingStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import { allConnections } from "@/stores/connectionStore";
import { useSessionStore } from "@/stores/sessionStore";
import { buildPingTargets } from "@/services/ping/pingTargets";
import { probeTarget } from "@/services/ping/probe";
import { DOWN_RETRY_MS, TICK_MS, confirmDown, selectDue, targetChanges } from "@/services/ping/schedule";

export function useHostPingPolling() {
  const [enabled] = useToggle("reachability");
  const clearStatuses = useHostPingStore((s) => s.clearStatuses);

  useEffect(() => {
    if (!enabled) {
      clearStatuses();
      return;
    }

    let cancelled = false;
    let dueAt: Record<string, number> = {};
    let keyOf = new Map<string, string>();
    const inFlight = new Set<string>();
    const failingSince = new Map<string, number>();

    // Stores are read through getState() rather than subscribed to: a write to
    // the connection store must not restart the schedule or trigger a probe.
    const tick = () => {
      const { sessions } = useSessionStore.getState();
      const targets = buildPingTargets(allConnections(), sessions);

      const { pollIntervalMs, activePollIntervalMs, setStatus } = useHostPingStore.getState();
      const now = Date.now();
      const changes = targetChanges(targets, keyOf);
      keyOf = changes.keyOf;
      if (changes.moved.length) clearStatuses(changes.moved);
      for (const key of changes.reprobe) dueAt[key] = now;
      const selected = selectDue(targets, dueAt, now, activePollIntervalMs, pollIntervalMs);
      dueAt = selected.dueAt;

      for (const target of selected.due) {
        if (inFlight.has(target.key)) continue;
        inFlight.add(target.key);
        const startedAt = Date.now();
        void probeTarget(target).then(({ status, latencyMs }) => {
          inFlight.delete(target.key);
          if (cancelled) return;
          if (status !== "down") {
            failingSince.delete(target.key);
          } else if (!confirmDown(failingSince, target.key, startedAt)) {
            dueAt[target.key] = Date.now() + DOWN_RETRY_MS;
            return;
          }
          for (const id of target.connectionIds) {
            if (keyOf.get(id) === target.key) setStatus(id, status, latencyMs);
          }
        });
      }
    };

    const interval = setInterval(tick, TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled, clearStatuses]);
}
