import { useState, type FC } from "react";
import { BottomSheet, Icon, MobileScreenHeader, StatusDot, useSessionById, useT } from "@voltius/ui";
import type { MobileScreenProps, PluginAPI, PluginSession } from "@/plugins/api";
import type { KubernetesPodRef } from "@/types";
import { age, podKey, sortedPods, type Pod } from "../kubectl";
import { usePodActions, usePods } from "../hooks";
import { TONE, containerActions, loadMessage, namespacesOf, unavailable, type PodHandlers, type T } from "../view";
import { LogLines, logsTitle } from "./LogsView";

export function createMobileKubernetesScreen(api: PluginAPI): FC<MobileScreenProps> {
  return function MobileKubernetesScreen({ sessionId, onBack }) {
    const t = useT(api);
    const session = useSessionById(api, sessionId);
    const message = unavailable(t, session);
    return (
      <div className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)">
        {message || !session ? (
          <>
            <MobileScreenHeader title={t("title")} subtitle={session?.connectionName} onBack={onBack} />
            <Empty text={message ?? ""} />
          </>
        ) : (
          <Cluster key={session.id} api={api} session={session} onBack={onBack} t={t} />
        )}
      </div>
    );
  };
}

function Cluster({ api, session, onBack, t }: { api: PluginAPI; session: PluginSession; onBack: () => void; t: T }) {
  const { load, scope, context, now, refresh } = usePods(api, session.id);
  const [namespace, setNamespace] = useState("");
  const [picking, setPicking] = useState(false);
  const [sheetFor, setSheetFor] = useState<Pod | null>(null);
  const { notice, confirm, setConfirm, openShell, remove } = usePodActions(api, session.id, t, () => api.ui.focusMobileTerminal());

  const namespaces = namespacesOf(load);
  const filter = namespaces.includes(namespace) ? namespace : "";
  const pods = load.kind === "ready" ? sortedPods(load.pods).filter((p) => !filter || p.namespace === filter) : [];
  const status = loadMessage(t, load, pods.length);

  const handlers: PodHandlers = {
    onLogs: (pod, container, previous) => {
      setSheetFor(null);
      api.ui.pushMobileScreen({
        kind: "kubernetes-logs",
        sessionId: session.id,
        pod: { namespace: pod.namespace, pod: pod.name, container },
        previous,
      });
    },
    onShell: (pod, container) => {
      setSheetFor(null);
      openShell(pod, container);
    },
  };

  return (
    <>
      <MobileScreenHeader
        title={t("title")}
        subtitle={[session.connectionName, context].filter(Boolean).join(" · ") || undefined}
        onBack={onBack}
      >
        <button onClick={refresh} aria-label={t("refresh")} className="p-2 text-(--t-text-dim)">
          <Icon icon="lucide:refresh-cw" width={18} />
        </button>
      </MobileScreenHeader>

      {namespaces.length > 1 && (
        <button
          onClick={() => setPicking(true)}
          className="flex items-center gap-2 mx-4 mt-2 px-3 py-2.5 rounded-xl text-sm text-(--t-text-primary) bg-(--t-bg-card)"
        >
          <Icon icon="lucide:layers" width={16} className="text-(--t-text-dim)" />
          <span className="flex-1 text-left truncate">{filter || t("allNamespaces")}</span>
          <Icon icon="lucide:chevron-down" width={16} className="text-(--t-text-dim)" />
        </button>
      )}
      {scope === "context" && <p className="px-4 pt-2 text-xs text-(--t-text-dim)">{t("contextNamespaceOnly")}</p>}
      {notice && <p role="status" className="px-4 pt-2 text-xs text-(--t-text-dim)">{notice}</p>}

      {status ? (
        <Empty text={status.text} warn={status.warn} />
      ) : (
        <div className="flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom,0px)]">
          {pods.map((pod, i) => (
            <div key={podKey(pod)}>
              {!filter && pod.namespace !== pods[i - 1]?.namespace && (
                <p className="px-4 pt-3 pb-1 text-[11px] font-semibold text-(--t-text-dim)">{pod.namespace}</p>
              )}
              <button
                onClick={() => setSheetFor(pod)}
                className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-(--t-bg-card) min-w-0"
              >
                <StatusDot tone={TONE[pod.tone]} label={pod.status} />
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="text-sm font-medium text-(--t-text-primary) truncate">{pod.name}</span>
                  <span className="text-xs text-(--t-text-dim) truncate">
                    <span className={pod.tone === "bad" ? "text-(--t-status-error)" : undefined}>{pod.status}</span>
                    {` · ${pod.ready}/${pod.total}`}
                    {pod.restarts > 0 && <span className="text-(--t-status-warning)">{` · ↻${pod.restarts}`}</span>}
                  </span>
                </span>
                <span className="shrink-0 text-xs tabular-nums text-(--t-text-dim)">{age(pod.createdAt, now)}</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {picking && (
        <BottomSheet title={t("namespace")} onClose={() => setPicking(false)}>
          <div className="flex flex-col">
            {["", ...namespaces].map((n) => (
              <SheetRow
                key={n || "*"}
                icon={n === filter ? "lucide:check" : "lucide:layers"}
                label={n || t("allNamespaces")}
                onClick={() => {
                  setNamespace(n);
                  setPicking(false);
                }}
              />
            ))}
          </div>
        </BottomSheet>
      )}

      {sheetFor && (
        <BottomSheet title={sheetFor.name} onClose={() => setSheetFor(null)}>
          <div className="flex flex-col">
            {sheetFor.containers.map((c) => (
              <div key={`${c.init}-${c.name}`} className="flex flex-col">
                <p className="px-3 pt-2 pb-1 text-xs text-(--t-text-dim) truncate">
                  {c.name}
                  {c.init && ` · ${t("init")}`}
                </p>
                {containerActions(t, sheetFor, c, handlers).map((a) => (
                  <SheetRow key={a.key} icon={a.icon} label={a.key === "previous" ? t("previousLogsHint") : a.label} onClick={a.run} />
                ))}
              </div>
            ))}
            <SheetRow
              icon="lucide:trash-2"
              label={t("delete")}
              danger
              onClick={() => {
                setConfirm(sheetFor);
                setSheetFor(null);
              }}
            />
          </div>
        </BottomSheet>
      )}

      {confirm && (
        <BottomSheet title={t("deleteTitle", { name: confirm.name })} onClose={() => setConfirm(null)}>
          <div className="flex flex-col gap-3 px-2 py-1">
            <p className="text-xs text-(--t-text-dim)">{t("deleteMessage", { namespace: confirm.namespace, name: confirm.name })}</p>
            <button
              onClick={() => void remove()}
              className="w-full rounded-xl py-3 text-sm font-medium"
              style={{ background: "var(--t-status-error)", color: "#fff" }}
            >
              {t("delete")}
            </button>
            <button
              onClick={() => setConfirm(null)}
              className="w-full rounded-xl py-3 text-sm text-(--t-text-primary)"
              style={{ background: "var(--t-bg-card)" }}
            >
              {t("cancel")}
            </button>
          </div>
        </BottomSheet>
      )}
    </>
  );
}

export function createMobileKubernetesLogsScreen(api: PluginAPI): FC<MobileScreenProps> {
  return function MobileKubernetesLogsScreen(props) {
    const { sessionId, onBack } = props;
    const target = props.pod as KubernetesPodRef;
    const previous = props.previous === true;
    const t = useT(api);
    const session = useSessionById(api, sessionId);
    const ready = session?.status === "connected";
    return (
      <div className="absolute inset-0 z-40 flex flex-col bg-(--t-bg-base)">
        <MobileScreenHeader title={logsTitle(t, target, previous)} subtitle={session?.connectionName} onBack={onBack} />
        {ready ? (
          <LogLines api={api} sessionId={sessionId} target={target} previous={previous} t={t} className="text-[11px] leading-4 px-3 py-2 pb-[env(safe-area-inset-bottom,0px)]" />
        ) : (
          <Empty text={t("notConnected")} />
        )}
      </div>
    );
  };
}

function SheetRow({ icon, label, onClick, danger }: { icon: string; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center gap-3 px-3 py-3 text-left active:bg-(--t-bg-card)"
      style={{ color: danger ? "var(--t-status-error)" : "var(--t-text-primary)" }}
    >
      <Icon icon={icon} width={18} />
      <span className="text-sm truncate">{label}</span>
    </button>
  );
}

function Empty({ text, warn }: { text: string; warn?: boolean }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 px-8 text-center">
      <Icon icon="devicon-plain:kubernetes" width={32} className="text-(--t-text-dim)" />
      <p className={`text-sm ${warn ? "text-(--t-status-error)" : "text-(--t-text-dim)"}`}>{text}</p>
    </div>
  );
}
