import type { KubernetesPodRef } from "@/types";

const LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const SUBDOMAIN = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

/** DNS-1123 label: namespace and container names. */
export function isKubernetesLabel(value: string): boolean {
  return LABEL.test(value);
}

/** DNS-1123 subdomain: pod names. */
export function isKubernetesPodName(value: string): boolean {
  return SUBDOMAIN.test(value);
}

/** Names that pass these rules hold nothing any shell expands, so they go unquoted. */
export function checkedPodRef<T extends Pick<KubernetesPodRef, "namespace" | "pod"> & { container?: string }>(ref: T): T {
  const checks: [string, boolean][] = [
    [ref.namespace, isKubernetesLabel(ref.namespace)],
    [ref.pod, isKubernetesPodName(ref.pod)],
  ];
  if (ref.container !== undefined) checks.push([ref.container, isKubernetesLabel(ref.container)]);
  const bad = checks.find(([, ok]) => !ok);
  if (bad) throw new Error(`Not a Kubernetes name: ${JSON.stringify(bad[0])}`);
  return ref;
}

/** The same line works in sh, bash, zsh, fish, cmd and PowerShell: no `$`, backtick, `%`, `!` or `^`. */
export function kubectlShellLine(ref: KubernetesPodRef): string {
  const { namespace, pod, container } = checkedPodRef(ref);
  return `kubectl exec -it --namespace=${namespace} ${pod} --container=${container} -- sh -c "command -v bash >/dev/null && exec bash || exec sh"`;
}
