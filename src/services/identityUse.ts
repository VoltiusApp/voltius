import type { Connection, ConnectionFormData, DatabaseSettings, Identity, RdpSettings } from "@/types";
import type { Can } from "@/services/credentialScope";

type Ref = { id: string; vault_id?: string | null };

const hidesSecrets = (can: Can, owner: Ref) => !can("VIEW_SECRETS", owner.vault_id ?? "personal", owner.id);

/** A hidden password may only go to a host that already uses it or that someone else controls: whoever edits the address could send it to their own server. */
export const mayPickIdentity = (can: Can, identity: Ref, host: Ref & { identity_id?: string }): boolean =>
  identity.id === host.identity_id || !hidesSecrets(can, identity) || !can("EDIT_CONNECTIONS", host.vault_id ?? "personal", host.id);

export type HostFields = Partial<ConnectionFormData>;
export interface LoadedHosts { hosts: readonly Connection[]; identity: (id: string) => Identity | undefined }

/** Whose saved password signs in: an identity, or a host with its own. */
export type LoginOwner = Pick<Connection, "id" | "vault_id" | "username"> & { name?: string };
interface Leg { owner: LoginOwner | undefined; route: string }

const DATABASE_ROUTE = ["engine", "tls_mode", "ca_pem", "client_cert_pem", "sqlite_path", "container"] as const satisfies readonly (keyof DatabaseSettings)[];
const RDP_ROUTE = ["domain", "kdc"] as const satisfies readonly (keyof RdpSettings)[];

const pick = <T extends object>(from: T | undefined, keys: readonly (keyof T)[]) => keys.map((k) => from?.[k]);

/** The form spells an unset option as undefined, false, "" or [], so none of them counts as a change. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.length > 0 ? value.map(canonical) : undefined;
  if (!value || typeof value !== "object") return value || undefined;
  const set = Object.entries(value).map(([k, v]) => [k, canonical(v)] as const).filter(([, v]) => v !== undefined);
  return set.length > 0 ? Object.fromEntries(set.sort(([a], [b]) => a.localeCompare(b))) : undefined;
}

const spell = (path: unknown[]) => JSON.stringify(canonical(path));

/** The proxy `firstHopProxy` picks: the first jump host's own, unless the host runs a proxy command. */
function firstProxyOf(host: HostFields, hosts: readonly Connection[]) {
  const first = host.jump_hosts?.[0];
  const dialed = first && hosts.find((h) => h.id === first.connection_id);
  const proxy = dialed?.proxy && host.proxy?.command === undefined ? dialed.proxy : host.proxy;
  return proxy?.mode === "direct" && proxy.command === undefined ? undefined : proxy;
}

/** What else decides where or how the sign-in is sent once the address is reached. */
const detailsOf = (host: HostFields): unknown[] => [
  host.connection_type || "ssh", host.ftp_secure, host.web_secure, host.webdav_url,
  pick(host.database, DATABASE_ROUTE), pick(host.rdp, RDP_ROUTE), host.rdp_gateway?.host, host.login_scripts, host.login_steps,
];

function hopsOf(host: HostFields, { hosts, identity }: LoadedHosts): { legs: Leg[]; path: unknown[] } {
  const path: unknown[] = [firstProxyOf(host, hosts)];
  const legs = (host.jump_hosts ?? []).map((jump): Leg => {
    const saved = hosts.find((h) => h.id === jump.connection_id);
    const { host: address, port, identity_id } = saved ?? jump;
    path.push([address, port]);
    return { owner: identity_id ? identity(identity_id) : saved, route: spell(path) };
  });
  return { legs, path };
}

/** How `host` is reached when it is itself only a jump host. */
const ownRoute = (host: Connection, loaded: LoadedHosts) => spell([...hopsOf(host, loaded).path, [host.host, host.port]]);

function legsOf(host: HostFields, self: Connection | undefined, loaded: LoadedHosts): Leg[] {
  const { legs, path } = hopsOf(host, loaded);
  const { identity_id, rdp_gateway } = host;
  return [
    ...legs,
    { owner: rdp_gateway?.identity_id ? loaded.identity(rdp_gateway.identity_id) : undefined, route: spell([...path, "gateway", rdp_gateway?.host]) },
    { owner: identity_id ? loaded.identity(identity_id) : self, route: spell([...path, [host.host, host.port], detailsOf(host)]) },
  ];
}

const jumpedOver = (host: HostFields, { hosts }: LoadedHosts) => hosts.filter((h) => host.jump_hosts?.some((j) => j.connection_id === h.id));

/** Whether `host` reaches this jump host the way the jump host's own settings do. */
export const jumpKeepsItsRoute = (host: Connection, index: number, jump: Connection, loaded: LoadedHosts): boolean =>
  hopsOf(host, loaded).legs[index]?.route === ownRoute(jump, loaded);

/** Whose hidden password saving `after` over `before` would send somewhere new, on that host or on one that jumps over it. */
export function loginSentElsewhere(can: Can, loaded: LoadedHosts, before: Connection | undefined, after: HostFields): LoginOwner | undefined {
  const rerouted = (known: Leg[], wanted: Leg[]) => {
    const trusted = new Set(known.map((l) => `${l.owner?.id} ${l.route}`));
    return wanted.find((l) => l.owner && !trusted.has(`${l.owner.id} ${l.route}`) && hidesSecrets(can, l.owner))?.owner;
  };
  const asSaved = jumpedOver(after, loaded).map((h): Leg => ({ owner: h.identity_id ? loaded.identity(h.identity_id) : h, route: ownRoute(h, loaded) }));
  const own = rerouted([...(before ? legsOf(before, before, loaded) : []), ...asSaved], legsOf(after, before, loaded));
  if (own || !before) return own;

  const saved = { ...loaded, hosts: loaded.hosts.map((h) => (h.id === before.id ? { ...h, ...after, id: h.id } as Connection : h)) };
  return loaded.hosts
    .filter((h) => h.id !== before.id && h.jump_hosts?.some((j) => j.connection_id === before.id))
    .map((h) => rerouted(legsOf(h, h, loaded), legsOf(h, h, saved)))
    .find((owner) => owner);
}
