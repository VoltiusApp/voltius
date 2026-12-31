import i18n from "@/i18n";
import type { ConnectionFormData, Identity } from "@/types";
import type { Can } from "@/services/credentialScope";

type Ref = { id: string; vault_id?: string | null };

const hidesSecrets = (can: Can, identity: Ref) => !can("VIEW_SECRETS", identity.vault_id ?? "personal", identity.id);

/** A hidden password may only go to a host someone else controls: whoever edits the address could send it to their own server. */
export const mayPickIdentity = (can: Can, identity: Ref, host: Ref): boolean =>
  !hidesSecrets(can, identity) || !can("EDIT_CONNECTIONS", host.vault_id ?? "personal", host.id);

type HostFields = Partial<ConnectionFormData>;

/** What decides where a host's sign-in is sent, or types it. */
const ROUTE_FIELDS = [
  "host", "port", "jump_hosts", "proxy", "rdp", "rdp_gateway", "ftp_secure", "web_secure",
  "webdav_url", "database", "login_scripts", "login_steps",
] as const satisfies readonly (keyof ConnectionFormData)[];

/** The form spells an unset option as undefined, false, "" or [], so none of them counts as a change. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.length > 0 ? value.map(canonical) : undefined;
  if (!value || typeof value !== "object") return value || undefined;
  const set = Object.entries(value).map(([k, v]) => [k, canonical(v)] as const).filter(([, v]) => v !== undefined);
  return set.length > 0 ? Object.fromEntries(set.sort(([a], [b]) => a.localeCompare(b))) : undefined;
}

const routeOf = (host: HostFields) =>
  JSON.stringify([host.connection_type || "ssh", ...ROUTE_FIELDS.map((f) => canonical(host[f]) ?? null)]);

const identityIdsOf = (host: HostFields): string[] =>
  [host.identity_id, host.rdp_gateway?.identity_id, ...(host.jump_hosts ?? []).map((j) => j.identity_id)].filter((id) => id !== undefined);

/** The identity whose hidden password saving `after` over `before` would send somewhere new. */
export function identitySentElsewhere(can: Can, find: (id: string) => Identity | undefined, before: HostFields | undefined, after: HostFields): Identity | undefined {
  const linked = before ? identityIdsOf(before) : [];
  const rerouted = !before || routeOf(before) !== routeOf(after);
  return identityIdsOf(after)
    .filter((id) => rerouted || !linked.includes(id))
    .map(find)
    .find((identity) => identity && hidesSecrets(can, identity));
}

export const identityHiddenError = (identity: Pick<Identity, "name" | "username">): Error =>
  new Error(i18n.t("common.error.identityHidden", { identity: identity.name?.trim() || identity.username }));

export async function assertIdentitiesStayPut(before: HostFields | undefined, after: HostFields): Promise<void> {
  if (identityIdsOf(after).length === 0) return;
  const [{ canFromStoresAsync }, { findLoadedIdentity }] = await Promise.all([
    import("@/services/permissionsFromStores"), import("@/services/loadedIdentities"),
  ]);
  const identity = identitySentElsewhere(await canFromStoresAsync(), findLoadedIdentity, before, after);
  if (identity) throw identityHiddenError(identity);
}
