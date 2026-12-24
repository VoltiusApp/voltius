import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { PortRow, type BadgeType } from "@/components/terminal/PortRow";
import { PortsPanelHeader } from "@/components/terminal/PortsPanelHeader";
import { QuickForwardRow } from "@/components/terminal/QuickForwardRow";
import { useSessionStore } from "@/stores/sessionStore";
import { usePortForwardingStore } from "@/stores/portForwardingStore";
import { useAllPortForwardingRules } from "@/hooks/useAllPortForwardingRules";
import { usePfState } from "@/hooks/usePfStates";
import {
  openPfTunnel,
  openRuleTunnel,
  closePfTunnel,
} from "@/services/portForwardingTunnels";
import { forwardOrNotify, forwardingPause } from "@/services/detectedPorts";
import { useAlwaysForward } from "@/hooks/useAlwaysForward";
import { AlwaysForwardButton } from "@/components/port_forwarding/AlwaysForwardButton";
import { createPfRule, updatePfRule, deletePfRule } from "@/services/portForwardingRules";
import { useDefaultVaultId, resolveVaultIdForSave } from "@/hooks/useWritableVaultIds";
import { useRuleStartErrors } from "@/hooks/useRuleStartErrors";
import { formatActiveTunnelLabel, formatRuleLabel, getLocalTunnelHttpUrl } from "@/utils/tunnelFormat";
import type { ActiveTunnel, PortForwardingRule } from "@/types";
import { PORT_FORWARDING_ICON } from "@/lib/conceptIcons";

const ORIGIN_BADGE: Record<ActiveTunnel["origin"]["type"], BadgeType> = { auto: "auto", detected: null, ad_hoc: "adhoc", rule: null };

export function PortsPanel() {
  const { t } = useTranslation();
  const { sessions, activeSessionId } = useSessionStore();
  const loadRules = usePortForwardingStore((s) => s.loadRules);
  const rules = useAllPortForwardingRules();
  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isSshSession = activeSession?.type === "ssh";
  const pfState = usePfState(isSshSession ? activeSession.id : null);
  const tunnels = pfState?.tunnels ?? [];
  const suppressedPorts = pfState?.suppressed_ports ?? [];
  // Ports the user deleted from this panel, per session — hidden even when suppressed
  const [hiddenPorts, setHiddenPorts] = useState<Set<string>>(new Set());
  const isHidden = (port: number) => hiddenPorts.has(`${activeSessionId}:${port}`);
  const hidePort = (port: number) => setHiddenPorts((prev) => new Set(prev).add(`${activeSessionId}:${port}`));
  const alwaysForward = useAlwaysForward();
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const { errorFor, startRuleOn } = useRuleStartErrors();

  const quickForwardInputRef = useRef<HTMLInputElement>(null);
  const savingTunnelsRef = useRef<Set<string>>(new Set());
  const defaultVaultId = useDefaultVaultId();
  const [renamingRuleId, setRenamingRuleId] = useState<string | null>(null);

  async function handleSaveAsRule(tunnel: ActiveTunnel) {
    if (!activeSessionId) return;
    if (savingTunnelsRef.current.has(tunnel.id)) return;
    savingTunnelsRef.current.add(tunnel.id);
    const key = `save-${tunnel.id}`;
    setBusyKey(key, true);
    try {
      const defaultName = t("terminal.ports.portLabel", { port: tunnel.remote_port });
      const rule = await createPfRule({
        name: defaultName,
        local_port: tunnel.local_port,
        remote_port: tunnel.remote_port,
        remote_host: tunnel.remote_host || "127.0.0.1",
        tunnel_type: "local",
        bind_host: tunnel.bind_host ?? "127.0.0.1",
        target_host: "127.0.0.1",
        connection_ids: activeSession?.connectionId ? [activeSession.connectionId] : [],
        vault_id: resolveVaultIdForSave(defaultVaultId),
      });
      await loadRules();
      // Re-open the running tunnel as rule-backed so it migrates ACTIVE → SAVED.
      await closePfTunnel(activeSessionId, tunnel.id);
      await openRuleTunnel(activeSessionId, rule);
      setRenamingRuleId(rule.id);
    } catch (e) {
      console.error("save as rule failed:", e);
    } finally {
      setBusyKey(key, false);
      savingTunnelsRef.current.delete(tunnel.id);
    }
  }

  async function commitRename(ruleId: string, name: string) {
    setRenamingRuleId(null);
    const rule = rules.find((r) => r.id === ruleId);
    if (!rule || name === rule.name) return;
    try {
      await updatePfRule(ruleId, {
        name,
        local_port: rule.local_port,
        remote_port: rule.remote_port,
        remote_host: rule.remote_host,
        tunnel_type: rule.tunnel_type,
        bind_host: rule.bind_host,
        target_host: rule.target_host,
        description: rule.description,
        connection_ids: rule.connection_ids,
        folder_id: rule.folder_id,
        vault_id: rule.vault_id,
      });
      await loadRules();
    } catch (e) {
      console.error("rename rule failed:", e);
    }
  }

  async function handleQuickForward(remotePort: number, localPort?: number) {
    if (!activeSessionId) return;
    await openPfTunnel({
      sessionId: activeSessionId,
      remotePort,
      localPort: localPort ?? remotePort,
      tunnelType: "local",
    });
  }

  useEffect(() => { loadRules(); }, []);

  function setBusyKey(key: string, on: boolean) {
    setBusy((prev) => { const s = new Set(prev); on ? s.add(key) : s.delete(key); return s; });
  }

  // ── Rule actions ──────────────────────────────────────────────────────────

  async function handleRuleEnable(rule: PortForwardingRule) {
    if (!activeSessionId) return;
    setBusyKey(rule.id, true);
    await startRuleOn(activeSessionId, rule);
    setBusyKey(rule.id, false);
  }

  async function handleRuleDisable(tunnelId: string, ruleId: string) {
    if (!activeSessionId) return;
    setBusyKey(ruleId, true);
    try { await closePfTunnel(activeSessionId, tunnelId); }
    catch (e) { console.error("pf_tunnel_close failed:", e); }
    finally { setBusyKey(ruleId, false); }
  }

  async function handleRuleDelete(rule: PortForwardingRule, activeTunnel?: ActiveTunnel) {
    if (!activeSessionId) return;
    setBusyKey(`del-${rule.id}`, true);
    try {
      if (activeTunnel) await closePfTunnel(activeSessionId, activeTunnel.id);
      await deletePfRule(rule.id);
      await loadRules();
    } catch (e) { console.error("rule delete failed:", e); }
    finally { setBusyKey(`del-${rule.id}`, false); }
  }

  // ── Auto/adhoc tunnel actions ──────────────────────────────────────────────

  async function handleAutoResume(port: number) {
    if (!activeSessionId) return;
    setBusyKey(`port-${port}`, true);
    await forwardOrNotify(activeSessionId, port);
    setBusyKey(`port-${port}`, false);
  }

  async function handleTunnelStop(tunnelId: string, key: string) {
    if (!activeSessionId) return;
    setBusyKey(key, true);
    try { await closePfTunnel(activeSessionId, tunnelId); }
    catch (e) { console.error("pf_tunnel_close failed:", e); }
    finally { setBusyKey(key, false); }
  }

  async function handleTunnelDelete(tunnel: ActiveTunnel, key: string) {
    if (!activeSessionId) return;
    setBusyKey(`del-${key}`, true);
    try {
      await closePfTunnel(activeSessionId, tunnel.id);
      // A detected port goes back to the detected list instead.
      if (tunnel.origin.type !== "detected") hidePort(tunnel.remote_port);
    } catch (e) { console.error("pf_tunnel_close failed:", e); }
    finally { setBusyKey(`del-${key}`, false); }
  }

  function handleSuppressedDelete(port: number) {
    hidePort(port);
  }

  if (!isSshSession) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 px-4 text-center text-(--t-text-dim)">
        <Icon icon={PORT_FORWARDING_ICON} width={24} />
        <span className="text-xs">{t("terminal.ports.sshRequired")}</span>
      </div>
    );
  }

  // Build lookup: rule_id → active tunnel
  const ruleToTunnel = new Map<string, ActiveTunnel>();
  const unclaimedTunnels: ActiveTunnel[] = [];
  for (const t of tunnels) {
    if (t.origin.type === "rule") ruleToTunnel.set(t.origin.rule_id, t);
    else unclaimedTunnels.push(t);
  }

  const rulePorts = new Set(rules.map((r) => r.remote_port));
  const suppressedRows = suppressedPorts.filter(
    (p) => !rulePorts.has(p) && !isHidden(p),
  );
  const visibleUnclaimed = unclaimedTunnels.filter((t) => !isHidden(t.remote_port));

  const detectedRows = (pfState?.detected_ports ?? []).filter((p) => !isHidden(p));

  const isEmpty = detectedRows.length === 0 && rules.length === 0 && visibleUnclaimed.length === 0 && suppressedRows.length === 0;
  const activeCount = tunnels.filter((t) => t.state === "active").length;

  return (
    <div className="flex flex-col h-full">
      <PortsPanelHeader
        activeCount={activeCount}
        autoForward={forwardingPause(t, activeSessionId ?? "", pfState)}
        onAdd={() => quickForwardInputRef.current?.focus()}
      />
      <div className="flex-1 min-h-0 overflow-y-auto">
      {isEmpty && (
        <div className="px-3 py-4 text-xs text-(--t-text-dim)">
          {t("terminal.ports.empty")}
        </div>
      )}

      {/* Saved rules */}
      {rules.length > 0 && (
        <div className="px-3 pt-2 pb-1 text-3xs font-semibold tracking-wide text-(--t-text-dim)">
          {t("terminal.ports.sectionSaved")}
        </div>
      )}
      {rules.map((rule) => {
        const tunnel = ruleToTunnel.get(rule.id);
        const isActive = !!tunnel;
        const error = errorFor(rule.id, tunnel);
        const isError = error !== undefined;
        return (
          <PortRow
            key={rule.id}
            label={rule.name}
            portInfo={formatRuleLabel(rule)}
            isActive={isActive && !isError}
            isError={isError}
            error={error}
            isBusy={busy.has(rule.id)}
            isDeleting={busy.has(`del-${rule.id}`)}
            badge={null}
            remoteListening={tunnel?.remote_listening}
            bytesTransferred={tunnel?.bytes_transferred}
            localPort={tunnel?.local_port}
            httpUrl={isActive && !isError && tunnel
              ? getLocalTunnelHttpUrl(rule.tunnel_type ?? "local", rule.remote_port, tunnel.local_port, tunnel.bind_host)
              : null}
            onToggle={() => isActive ? handleRuleDisable(tunnel!.id, rule.id) : handleRuleEnable(rule)}
            onDelete={() => handleRuleDelete(rule, tunnel)}
            isRenaming={renamingRuleId === rule.id}
            defaultName={rule.name}
            onRenameCommit={(name) => commitRename(rule.id, name)}
            onRenameCancel={() => setRenamingRuleId(null)}
          />
        );
      })}

      {/* Active auto/adhoc tunnels + suppressed auto ports */}
      {(visibleUnclaimed.length > 0 || suppressedRows.length > 0) && (
        <>
          {visibleUnclaimed.length > 0 && (
            <div className="px-3 pt-2 pb-1 text-3xs font-semibold tracking-wide text-(--t-text-dim)">
              {t("terminal.ports.sectionActive")}
            </div>
          )}

          {visibleUnclaimed.map((tunnel) => {
            const key = `unclaimed-${tunnel.id}`;
            const isError = typeof tunnel.state === "object" && "error" in tunnel.state;
            const label = tunnel.tunnel_type === "dynamic"
              ? `SOCKS5 :${tunnel.local_port}`
              : t("terminal.ports.portLabel", { port: tunnel.remote_port });
            return (
              <PortRow
                key={tunnel.id}
                label={label}
                portInfo={formatActiveTunnelLabel(tunnel)}
                isActive={!isError}
                isError={isError}
                isBusy={busy.has(key)}
                isDeleting={busy.has(`del-${key}`)}
                isSaving={busy.has(`save-${tunnel.id}`)}
                badge={ORIGIN_BADGE[tunnel.origin.type]}
                remoteListening={tunnel.remote_listening}
                bytesTransferred={tunnel.bytes_transferred}
                localPort={tunnel.local_port}
                httpUrl={getLocalTunnelHttpUrl(tunnel.tunnel_type ?? "local", tunnel.remote_port, tunnel.local_port, tunnel.bind_host)}
                onToggle={() => handleTunnelStop(tunnel.id, key)}
                onDelete={() => handleTunnelDelete(tunnel, key)}
                onSaveAsRule={tunnel.tunnel_type === "dynamic" ? undefined : () => handleSaveAsRule(tunnel)}
              />
            );
          })}

          {suppressedRows.length > 0 && (
            <div className="px-3 pt-2 pb-1 text-3xs font-semibold tracking-wide text-(--t-text-dim)">
              {t("terminal.ports.sectionSuppressed")}
            </div>
          )}

          {suppressedRows.map((port) => {
            const key = `port-${port}`;
            return (
              <PortRow
                key={`suppressed-${port}`}
                label={t("terminal.ports.portLabel", { port })}
                portInfo={`${port} → 127.0.0.1:${port}`}
                isActive={false}
                isBusy={busy.has(key)}
                isDeleting={false}
                badge="auto"
                onToggle={() => handleAutoResume(port)}
                onDelete={() => handleSuppressedDelete(port)}
              />
            );
          })}
        </>
      )}

      {detectedRows.length > 0 && (
        <>
          <div className="px-3 pt-2 pb-1 text-3xs font-semibold tracking-wide text-(--t-text-dim)">
            {t("terminal.ports.sectionDetected")}
          </div>
          {detectedRows.map((port) => (
            <PortRow
              key={`detected-${port}`}
              label={t("terminal.ports.portLabel", { port })}
              portInfo={t("terminal.ports.notForwarded")}
              isActive={false}
              isBusy={busy.has(`port-${port}`)}
              isDeleting={false}
              badge={null}
              onForward={() => handleAutoResume(port)}
            />
          ))}
          <AlwaysForwardButton always={alwaysForward(activeSession.id)} />
        </>
      )}
      </div>
      <QuickForwardRow inputRef={quickForwardInputRef} onSubmit={handleQuickForward} />
    </div>
  );
}

