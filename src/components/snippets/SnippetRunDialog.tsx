import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { DialogActions, DialogButton, SectionedDialog } from "@/components/shared/AdaptiveDialog";
import { ConnectionAvatar } from "@/components/shared/ConnectionAvatar";
import { HostRow } from "@/components/shared/HostRow";
import { StatusDot } from "@/components/shared/StatusDot";
import { TextActionButton } from "@/components/shared/TextActionButton";
import { WorkspaceOverlay } from "@/components/shared/WindowPortal";
import { useCopyText } from "@/hooks/useCopyText";
import { stopHostRun } from "@/services/snippetBackgroundRun";
import { isRunning, useSnippetRunStore, type HostRun, type SnippetRun } from "@/stores/snippetRunStore";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import type { StatusTone } from "@/utils/statusTone";

const TONE: Record<HostRun["status"], StatusTone> = { running: "connecting", done: "connected", failed: "error", stopped: "idle" };

export function SnippetRunDialog() {
  const run = useSnippetRunStore((s) => (s.shownId ? s.runs[s.shownId] : undefined));
  if (!run) return null;
  return <WorkspaceOverlay key={run.hosts[0]?.id}><RunResults run={run} /></WorkspaceOverlay>;
}

function RunResults({ run }: { run: SnippetRun }) {
  const { t } = useTranslation();
  const close = () => useSnippetRunStore.getState().show(null);
  const [openId, setOpenId] = useState(run.hosts.length === 1 ? run.hosts[0].id : null);
  const finished = run.hosts.filter((h) => h.status !== "running").length;
  const failed = run.hosts.filter((h) => h.status === "failed").length;

  return (
    <SectionedDialog
      onClose={close}
      title={run.name}
      subtitle={[
        t("snippets.runs.finished", { finished, total: run.hosts.length }),
        failed > 0 && t("snippets.runs.failedCount", { count: failed }),
      ].filter(Boolean).join(" · ")}
      icon="lucide:braces"
      className="w-[min(40rem,calc(100vw-2rem))] max-h-[min(40rem,85vh)]"
      bodyClassName="p-2"
      footer={(
        <DialogActions>
          {isRunning(run) && (
            <DialogButton tone="secondary" onClick={() => run.hosts.forEach((h) => stopHostRun(run.snippetId, h))}>
              {t("snippets.runs.stopAll")}
            </DialogButton>
          )}
          <DialogButton tone="primary" onClick={close}>{t("common.action.close")}</DialogButton>
        </DialogActions>
      )}
    >
      {run.hosts.map((host) => (
        <HostResult
          key={host.id}
          host={host}
          open={openId === host.id}
          onToggle={() => setOpenId((id) => (id === host.id ? null : host.id))}
          onStop={() => stopHostRun(run.snippetId, host)}
        />
      ))}
    </SectionedDialog>
  );
}

function HostResult({ host, open, onToggle, onStop }: { host: HostRun; open: boolean; onToggle: () => void; onStop: () => void }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyText();
  const running = host.status === "running";
  return (
    <div data-host-run={host.status}>
      <HostRow
        avatar={<ConnectionAvatar connection={host.connection} size={28} />}
        name={connectionDisplayName(host.connection)}
        sub={host.error ?? t(`snippets.runs.status.${host.status}`)}
        isSelected={false}
        onClick={onToggle}
        trailing={(
          <span className="flex items-center gap-3 shrink-0">
            <StatusDot tone={TONE[host.status]} motion={running ? "pulse" : undefined} label={t(`snippets.runs.status.${host.status}`)} />
            <Icon icon={open ? "lucide:chevron-down" : "lucide:chevron-right"} width={14} className="text-(--t-text-dim)" />
          </span>
        )}
      />
      {open && (
        <div className="px-3 pb-3">
          {host.cut && <p className="pb-1.5 text-xs text-(--t-text-dim)">{t("snippets.runs.cut")}</p>}
          <pre
            className="m-0 p-3 max-h-72 overflow-auto rounded-lg text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere select-text"
            style={{ background: "var(--t-bg-terminal)", color: host.output ? "var(--t-terminal-foreground)" : "var(--t-text-dim)", fontFamily: "var(--t-terminal-font-family)" }}
          >
            {host.output || t("snippets.runs.noOutput")}
          </pre>
          <div className="flex justify-end gap-1 pt-1.5">
            {running && <TextActionButton label={t("snippets.runs.stop")} tone="muted" onClick={onStop} />}
            <TextActionButton label={copied ? t("importExport.copied") : t("common.action.copy")} disabled={!host.output} onClick={() => copy(host.output)} />
          </div>
        </div>
      )}
    </div>
  );
}
