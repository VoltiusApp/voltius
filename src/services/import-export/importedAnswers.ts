import type { Connection, ConnectionFormData } from "@/types";
import { savedLoginScripts } from "@/services/loginScripts";
import { loginSecretsKey } from "@/services/teamVaultSecretKeys";
import { reportUploadFailure } from "@/services/secretRouting";
import { storeSecret } from "@/services/vault";
import { groupBy } from "@/utils/groupBy";
import type { Dupes } from "./context";
import type { ConnectionExport, ImportNotice } from "./formats";

/** The host that gets a session's answers, or why none does. */
export type AnswersTarget = { host: Connection } | { notice: ImportNotice["kind"] };

/** For each session with answers whose host is already in the vault: where the answers can go on their own.
 *  Only when it is clear which host is meant, and never over answers that host already has. */
export function answersTargets(connections: ConnectionExport[], dupes: Dupes): Map<ConnectionExport, AnswersTarget> {
  const found = connections
    .filter((c) => savedLoginScripts(c).length > 0)
    .map((session) => ({ session, hosts: dupes.hostsAt(session) }))
    .filter(({ hosts }) => hosts.length > 0);
  const claims = groupBy(found, ({ hosts }) => hosts[0].id);
  return new Map(found.map(({ session, hosts }): [ConnectionExport, AnswersTarget] => {
    const [host] = hosts;
    if (hosts.length > 1 || claims.get(host.id)!.length > 1) return [session, { notice: "logonActionsHosts" }];
    return [session, savedLoginScripts(host).length > 0 ? { notice: "logonActionsKept" } : { host }];
  }));
}

interface AnswersStore {
  find: (id: string) => Connection | undefined;
  patch: (c: Connection, p: Partial<ConnectionFormData>) => Promise<void>;
}

/** Adds the answers to a host that is already there and changes nothing else on it. */
export async function addAnswers(
  id: string,
  session: ConnectionExport,
  { find, patch }: AnswersStore,
): Promise<void> {
  // The review can be old by now: the host may have changed, or got answers of its own.
  const current = () => {
    const host = find(id);
    if (!host || savedLoginScripts(host).length > 0) throw new Error("the host is gone or already has answers");
    return host;
  };
  current();
  // First, so that a failure leaves no answer without the password it sends.
  if (session.login_secrets) await storeSecret(loginSecretsKey(id), session.login_secrets).catch(reportUploadFailure("import"));
  await patch(current(), { login_scripts: session.login_scripts, login_steps: session.login_steps });
}
