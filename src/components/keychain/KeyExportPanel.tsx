import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useRipple } from "@/hooks/useRipple";
import { useConnectionStore } from "@/stores/connectionStore";
import { addKeyToHost, DEFAULT_EXPORT_SCRIPT } from "@/services/keyExport";
import { ensurePublicKey } from "@/services/publicKeyStore";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { statusSurface } from "@/components/shared/statusSurface";
import { chevronRotateStyle } from "@/utils/icons";
import { connectionIconKey } from "@/utils/iconOptions";
import {
  PanelShell, PanelHeader, FormSection,
  formInputClass, formInputStyle, formLabelClass, formLabelStyle,
} from "@/components/shared/Panel";
import { BaseCard } from "@/components/shared/BaseCard";
import { HostPickerPanel } from "@/components/shared/HostPickerPanel";
import { SlideOver } from "@/components/shared/slideOver";
import { connectionIconKey, getConnectionIcon, getConnectionIconColor } from "@/utils/icons";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { KeyCardContent } from "./KeyCards";
import type { SortMode } from "@/components/shared/ToolbarViewControls";
import type { SshKey } from "@/types";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { compareStrings } from "@/utils/localeFormat";
import { proxyCommandPromptOfError, type ProxyCommandPrompt } from "@/services/proxyCommandTrust";
import { ProxyCommandApproval } from "@/components/shared/ProxyCommandApproval";

// ─────────────────────────────────────────────────────────────────
// sortByMode helper (used by KeychainPage for keys/identities)
// ─────────────────────────────────────────────────────────────────

export function sortByMode<T extends { name?: string; created_at: string }>(items: T[], mode: SortMode): T[] {
  return [...items].sort((a, b) => {
    switch (mode) {
      case "name-asc":  return compareStrings(a.name ?? "", b.name ?? "");
      case "name-desc": return compareStrings(b.name ?? "", a.name ?? "");
      case "newest":    return b.created_at.localeCompare(a.created_at);
      case "oldest":    return a.created_at.localeCompare(b.created_at);
      default:          return 0;
    }
  });
}

// ─────────────────────────────────────────────────────────────────
// KeyExportPanel (side panel)
// ─────────────────────────────────────────────────────────────────

export function KeyExportPanel({ sshKey, onClose }: { sshKey: SshKey; onClose: () => void }) {
  const { t } = useTranslation();
  const { connections, loadConnections } = useConnectionStore();
  const [selectedHostId, setSelectedHostId] = useState("");
  const [location, setLocation] = useState(".ssh");
  const [filename, setFilename] = useState("authorized_keys");
  const [script, setScript] = useState(DEFAULT_EXPORT_SCRIPT);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showHostSelect, setShowHostSelect] = useState(false);
  const [exportStatus, setExportStatus] = useState<"idle" | "loading" | "error">("idle");
  const [exportError, setExportError] = useState("");
  const [proxyPrompt, setProxyPrompt] = useState<ProxyCommandPrompt>();
  const [publicHalf, setPublicHalf] = useState<"checking" | "ready" | "missing">("checking");
  const { createRipple: rippleExport, rippleEls: ripplesExport } = useRipple();

  useEffect(() => { void loadConnections(); }, [loadConnections]);

  // Asked before a host is even picked: a key imported private-only has nothing
  // to deploy, and finding that out after choosing a host and pressing the
  // button is what made the failure read like a broken feature.
  useEffect(() => {
    let cancelled = false;
    setPublicHalf("checking");
    void ensurePublicKey(sshKey).then((pub) => {
      if (!cancelled) setPublicHalf(pub ? "ready" : "missing");
    });
    return () => { cancelled = true; };
  }, [sshKey]);

  const selectedHost = connections.find((c) => c.id === selectedHostId);
  const canExport = !!selectedHost && publicHalf === "ready" && exportStatus !== "loading";

  const handleExport = async () => {
    if (!selectedHost) return;
    setExportStatus("loading");
    setExportError("");
    setProxyPrompt(undefined);
    try {
      await addKeyToHost({ sshKey, connection: selectedHost, location, filename, script });
      // Said where the eye already is rather than in a panel that is closing.
      useNotificationStore.getState().addToast({
        source: APP_SOURCE,
        type: "toast",
        message: t("keychain.exportPanel.successMessage"),
        severity: "success",
        duration: 4000,
      });
      setExportStatus("idle");
      onClose();
    } catch (e) {
      setExportError(String(e));
      setProxyPrompt(proxyCommandPromptOfError(e, handleExport));
      setExportStatus("error");
    }
  };

  return (
    <div className="relative h-full overflow-hidden">
      <PanelShell>
        <PanelHeader icon="lucide:square-arrow-right" title={t("keychain.common.addToHost")} onClose={onClose} />
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">

          <BaseCard isList={false} className="cursor-default">
            <KeyCardContent sshKey={sshKey} avatarSize={48} iconSize={24} />
          </BaseCard>

          {publicHalf === "missing" && (
            <div className="flex gap-2 px-3 py-2.5 rounded-lg mx-1 text-xs" style={statusSurface("warning")}>
              <Icon icon="lucide:triangle-alert" width={14} className="shrink-0" style={{ marginTop: 1 }} />
              <p className="leading-relaxed">{t("keychain.exportPanel.missingPublicKeyNotice")}</p>
            </div>
          )}

          <FormSection label={t("keychain.exportPanel.exportSectionLabel")}>
            <div className="space-y-3 p-1">
              <div>
                <label className={formLabelClass} style={formLabelStyle}>{t("keychain.exportPanel.destinationHost")}</label>
                <button
                  onClick={() => setShowHostSelect(true)}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm outline-hidden transition-colors bg-(--t-bg-base) border border-(--t-border) hover-edge"
                  style={{ color: selectedHost ? "var(--t-text-primary)" : "var(--t-text-muted)" }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {selectedHost && (() => {
                      const displayIcon = connectionIconKey(selectedHost);
                      return (
                      <AvatarTile
                        base={displayIcon ? getConnectionIconColor(displayIcon) : "var(--t-bg-card-avatar)"}
                        icon={displayIcon ? getConnectionIcon(displayIcon) : "lucide:server"}
                        iconSize={11}
                        className="rounded-md text-white"
                        style={{ width: "1.333rem", height: "1.333rem" }}
                      />
                      );
                    })()}
                    <span className="truncate">{selectedHost ? connectionDisplayName(selectedHost) : t("keychain.exportPanel.selectHostPlaceholder")}</span>
                  </div>
                  <Icon icon="lucide:chevron-right" width={14} className="text-(--t-text-muted) shrink-0" />
                </button>
              </div>
              <div>
                <label className={formLabelClass} style={formLabelStyle}>{t("keychain.exportPanel.location")}</label>
                <input value={location} onChange={(e) => setLocation(e.target.value)} className={`${formInputClass} font-mono`} style={formInputStyle} />
              </div>
              <div>
                <label className={formLabelClass} style={formLabelStyle}>{t("keychain.exportPanel.filename")}</label>
                <input value={filename} onChange={(e) => setFilename(e.target.value)} className={`${formInputClass} font-mono`} style={formInputStyle} />
              </div>
              <div className="flex gap-2 p-3 rounded-lg bg-(--t-bg-card-hover)">
                <Icon icon="lucide:info" width={14} className="text-(--t-text-notice) shrink-0" style={{ marginTop: 1 }} />
                <p className="text-xs leading-relaxed text-(--t-text-notice)">
                  {t("keychain.exportPanel.unixOnlyNotice")}
                </p>
              </div>
            </div>
          </FormSection>

          <FormSection label={t("keychain.exportPanel.advanced")}>
            <div className="p-1">
              <button onClick={() => setAdvancedOpen((o) => !o)} className="flex items-center gap-2 w-full mb-2">
                <span className="flex-1 text-left text-xs text-(--t-text-muted)">{t("keychain.exportPanel.exportScriptLabel")}</span>
                <Icon icon="lucide:chevron-down" width={14} className="text-(--t-text-muted)" style={chevronRotateStyle(advancedOpen)} />
              </button>
              {advancedOpen && (
                <textarea
                  value={script}
                  onChange={(e) => setScript(e.target.value)}
                  rows={9}
                  className="form-input w-full px-2.5 py-2 rounded-md text-xs outline-hidden font-mono resize-none bg-(--t-bg-base) border border-(--t-border) text-(--t-text-primary)"
                  style={{ lineHeight: 1.6 }}
                />
              )}
            </div>
          </FormSection>

        </div>

        {/* The outcome belongs against the button that caused it: in the scroll
            area it landed below the fold, so a click looked like it did nothing. */}
        <div className="px-4 py-3 border-t border-t-(--t-border) space-y-2" data-export-footer>
          {exportStatus === "error" && proxyPrompt && <ProxyCommandApproval prompt={proxyPrompt} />}
          {exportStatus === "error" && !proxyPrompt && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg max-h-20 overflow-y-auto" style={statusSurface("error")}>
              <Icon icon="lucide:circle-x" width={14} className="shrink-0" style={{ marginTop: 1 }} />
              <span className="text-xs break-all">{exportError}</span>
            </div>
          )}
          <button
            onClick={() => { void handleExport(); }}
            onPointerDown={canExport ? rippleExport : undefined}
            disabled={!canExport}
            className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-opacity bg-(--t-accent) text-(--t-on-accent) relative overflow-hidden"
            style={{
              opacity: canExport ? 1 : 0.5,
              cursor: canExport ? "pointer" : "not-allowed",
            }}
          >
            {ripplesExport}
            {exportStatus === "loading"
              ? <><Icon icon="lucide:loader" width={14} className="animate-spin" />{t("keychain.exportPanel.exportingLabel")}</>
              : <><Icon icon="lucide:square-arrow-right" width={14} />{t("keychain.common.addToHost")}</>
            }
          </button>
        </div>
      </PanelShell>

      <SlideOver open={showHostSelect} className="border-l border-l-(--t-bg-terminal) border-t border-t-(--t-bg-card-hover)">
        <HostPickerPanel
          selectedHostId={selectedHostId}
          onPick={(h) => { if (h.kind === "remote") setSelectedHostId(h.connection.id); setShowHostSelect(false); }}
          onBack={() => setShowHostSelect(false)}
          vaultId={sshKey.vault_id ?? "personal"}
        />
      </SlideOver>
    </div>
  );
}
