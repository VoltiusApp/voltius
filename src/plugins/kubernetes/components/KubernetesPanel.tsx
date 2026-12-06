import { useState, type FC } from "react";
import { ConfirmModal, FormSelect, Icon, StatusDot, useActiveSession, useT } from "@voltius/ui";
import type { PluginAPI, PluginSession } from "@/plugins/api";
import { age, podKey, sortedPods, type Pod } from "../kubectl";
import { usePodActions, usePods } from "../hooks";
import { TONE, containerActions, loadMessage, namespacesOf, unavailable, type PodHandlers, type T } from "../view";
import { LogsView } from "./LogsView";

interface LogTarget {
  pod: Pod;
  container: string;
  previous: boolean;
}

export function createKubernetesPanel(api: PluginAPI): FC {
  return function KubernetesPanel() {
    const t = useT(api);
    const session = useActiveSession(api);
    const message = unavailable(t, session);
    if (message || !session) return <Hint text={message ?? ""} />;
    return <Cluster key={session.id} api={api} session={session} t={t} />;
  };
}

function Cluster({ api, session, t }: { api: PluginAPI; session: PluginSession; t: T }) {
  const { load, scope, context, now, refresh } = usePods(api, session.id);
  const [namespace, setNamespace] = useState("");
  const [openPod, setOpenPod] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogTarget | null>(null);
  const { notice, confirm, setConfirm, openShell, remove } = usePodActions(api, session.id, t, () => api.ui.setActiveNav("terminal"));

  const namespaces = namespacesOf(load);
  const filter = namespaces.includes(namespace) ? namespace : "";

  if (logs) {
    return (
      <LogsView
        api={api}
        sessionId={session.id}
        target={{ namespace: logs.pod.namespace, pod: logs.pod.name, container: logs.container }}
        previous={logs.previous}
        onBack={() => setLogs(null)}
        t={t}
      />
    );
  }

  const pods = load.kind === "ready" ? sortedPods(load.pods).filter((p) => !filter || p.namespace === filter) : [];
  const groups = [...new Set(pods.map((p) => p.namespace))];
  const status = loadMessage(t, load, pods.length);

  const handlers: PodHandlers = {
    onLogs: (pod, container, previous) => setLogs({ pod, container, previous }),
    onShell: openShell,
  };

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--t-border) shrink-0">
        <Icon icon="devicon-plain:kubernetes" width={13} className="text-(--t-text-muted) shrink-0" />
        <span className="flex-1 min-w-0 truncate text-[11px] text-(--t-text-muted)" title={context ?? undefined}>
          {context ? t("context", { name: context }) : t("noContext")}
        </span>
        <button
          onClick={refresh}
          title={t("refresh")}
          aria-label={t("refresh")}
          className="p-1 rounded-sm text-(--t-text-muted) hover:text-(--t-text-primary) hover:bg-(--t-bg-card-hover)"
        >
          <Icon icon="lucide:refresh-cw" width={12} />
        </button>
      </div>

      {(namespaces.length > 1 || scope === "context" || notice) && (
        <div className="flex flex-col gap-1.5 px-3 py-2 border-b border-(--t-border) shrink-0">
          {namespaces.length > 1 && (
            <FormSelect
              value={filter}
              ariaLabel={t("namespace")}
              options={[{ value: "", label: t("allNamespaces") }, ...namespaces.map((n) => ({ value: n, label: n }))]}
              onChange={setNamespace}
            />
          )}
          {scope === "context" && <p className="text-[10px] text-(--t-text-muted)">{t("contextNamespaceOnly")}</p>}
          {notice && <p role="status" className="text-[10px] text-(--t-text-muted)">{notice}</p>}
        </div>
      )}

      {status && <Hint text={status.text} warn={status.warn} />}

      {groups.map((n) => (
        <div key={n}>
          <p className="px-3 pt-2 pb-1 text-[10px] font-semibold text-(--t-text-muted)">{n}</p>
          {pods
            .filter((p) => p.namespace === n)
            .map((pod) => (
              <PodRow
                key={podKey(pod)}
                pod={pod}
                now={now}
                open={openPod === podKey(pod)}
                onToggle={() => setOpenPod(openPod === podKey(pod) ? null : podKey(pod))}
                onDelete={() => setConfirm(pod)}
                handlers={handlers}
                t={t}
              />
            ))}
        </div>
      ))}

      {confirm && (
        <ConfirmModal
          title={t("deleteTitle", { name: confirm.name })}
          message={t("deleteMessage", { namespace: confirm.namespace, name: confirm.name })}
          confirmLabel={t("delete")}
          onConfirm={() => void remove()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

function PodRow({ pod, now, open, onToggle, onDelete, handlers, t }: {
  pod: Pod;
  now: number;
  open: boolean;
  onToggle: () => void;
  onDelete: () => void;
  handlers: PodHandlers;
  t: T;
}) {
  return (
    <div className="border-b border-(--t-border) last:border-0">
      <div
        onClick={onToggle}
        title={pod.node ? t("node", { name: pod.node }) : undefined}
        className="flex items-center gap-2 px-3 py-1.5 hover:bg-(--t-bg-card-hover) cursor-pointer select-none"
      >
        <StatusDot tone={TONE[pod.tone]} size="sm" label={pod.status} />
        <span className="flex-1 min-w-0 truncate text-[11px] font-medium text-(--t-text-primary)">{pod.name}</span>
        {pod.tone !== "ok" && (
          <span className={`shrink-0 text-[10px] ${pod.tone === "bad" ? "text-(--t-status-error)" : "text-(--t-text-muted)"}`}>{pod.status}</span>
        )}
        <span title={t("ready")} className="shrink-0 text-[10px] tabular-nums text-(--t-text-muted)">{pod.ready}/{pod.total}</span>
        {pod.restarts > 0 && (
          <span title={t("restarts", { count: pod.restarts })} className="shrink-0 text-[10px] tabular-nums text-(--t-status-warning)">↻{pod.restarts}</span>
        )}
        <span className="shrink-0 w-9 text-right text-[10px] tabular-nums text-(--t-text-muted)">{age(pod.createdAt, now)}</span>
        <Icon icon={open ? "lucide:chevron-up" : "lucide:chevron-down"} width={12} className="shrink-0 text-(--t-text-muted)" />
      </div>
      {open && (
        <div className="flex flex-col gap-0.5 px-3 pb-2 pl-6">
          {pod.containers.map((c) => (
            <div key={`${c.init}-${c.name}`} className="flex items-center gap-1 min-w-0">
              <Icon icon={c.init ? "lucide:hourglass" : "lucide:box"} width={11} className="shrink-0 text-(--t-text-muted)" />
              <span className="flex-1 min-w-0 truncate text-[10px] text-(--t-text-primary)">
                {c.name}
                {c.init && <span className="text-(--t-text-muted)">{` · ${t("init")}`}</span>}
              </span>
              {containerActions(t, pod, c, handlers).map((a) => (
                <button
                  key={a.key}
                  onClick={a.run}
                  title={a.key === "previous" ? t("previousLogsHint") : a.label}
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] text-(--t-text-muted) hover:text-(--t-text-primary) hover:bg-(--t-bg-card-hover)"
                >
                  <Icon icon={a.icon} width={11} />
                  {a.label}
                </button>
              ))}
            </div>
          ))}
          <div className="flex justify-end">
            <button
              onClick={onDelete}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] text-(--t-status-error) opacity-70 hover:opacity-100 hover:bg-(--t-bg-card-hover)"
            >
              <Icon icon="lucide:trash-2" width={11} />
              {t("delete")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Hint({ text, warn }: { text: string; warn?: boolean }) {
  return <p className={`px-3 py-3 text-[11px] leading-relaxed ${warn ? "text-(--t-status-error)" : "text-(--t-text-muted)"}`}>{text}</p>;
}
