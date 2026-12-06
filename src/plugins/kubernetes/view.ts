import type { PluginAPI, PluginSession } from "@/plugins/api";
import type { StatusTone } from "@voltius/ui";
import type { Pod, PodContainer } from "./kubectl";
import type { Load } from "./hooks";

export type T = PluginAPI["i18n"]["t"];

export const TONE: Record<Pod["tone"], StatusTone> = { ok: "connected", pending: "connecting", bad: "error", done: "idle" };

export function unavailable(t: T, session: PluginSession | null | undefined): string | null {
  if (!session) return t("noSession");
  if (session.type !== "ssh" && session.type !== "local") return t("unsupported");
  if (session.status !== "connected") return t("notConnected");
  return null;
}

export function loadMessage(t: T, load: Load, shown: number): { text: string; warn: boolean } | null {
  if (load.kind === "loading") return { text: t("loading"), warn: false };
  if (load.kind === "ready") return shown === 0 ? { text: t("noPods"), warn: false } : null;
  const text = {
    noKubectl: () => t("noKubectl"),
    noCluster: () => t("noCluster", { error: load.message }),
    forbidden: () => t("forbidden", { error: load.message }),
    timedOut: () => t("timedOut"),
    tooLarge: () => t("tooLarge"),
    other: () => t("failed", { error: load.message || t("noOutput") }),
  }[load.reason]();
  return { text, warn: load.reason !== "noKubectl" };
}

export interface ContainerAction {
  key: string;
  label: string;
  icon: string;
  run: () => void;
}

export interface PodHandlers {
  onLogs(pod: Pod, container: string, previous: boolean): void;
  onShell(pod: Pod, container: string): void;
}

export function containerActions(t: T, pod: Pod, c: PodContainer, on: PodHandlers): ContainerAction[] {
  const actions: ContainerAction[] = [
    { key: "logs", label: t("logs"), icon: "lucide:scroll-text", run: () => on.onLogs(pod, c.name, false) },
  ];
  if (c.restarts > 0) {
    actions.push({ key: "previous", label: t("previousLogs"), icon: "lucide:history", run: () => on.onLogs(pod, c.name, true) });
  }
  if (!c.init) {
    actions.push({ key: "shell", label: t("shell"), icon: "lucide:square-terminal", run: () => on.onShell(pod, c.name) });
  }
  return actions;
}

export function namespacesOf(load: Load): string[] {
  if (load.kind !== "ready") return [];
  return [...new Set([...load.pods.values()].map((p) => p.namespace))].sort();
}
