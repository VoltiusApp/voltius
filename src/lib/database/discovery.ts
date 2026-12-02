// Docker / Coolify database discovery: builds the remote command and turns its
// `docker inspect` output into connection suggestions. Pure — the SSH transport
// lives in the UI layer. Imported by node tests: keep `.ts` suffixes, no enums.
import type { Environment } from "./types.ts";
import {
  classifyImage,
  credentialsFor,
  envMap,
  guessEnvironment,
  internalPort,
  validPort,
  type ServerEngine,
  type UnsupportedKind,
} from "./discoveryRules.ts";

export { classifyImage, guessEnvironment, imageRepository } from "./discoveryRules.ts";
export type { ServerEngine, UnsupportedKind } from "./discoveryRules.ts";

/** Marker the remote script prints when the docker CLI is missing. */
const NO_DOCKER_MARKER = "__VOLTIUS_NO_DOCKER__";

export type DiscoveryWarning =
  | "no-password"
  | "password-file"
  | "no-address"
  | "not-running";

export interface DiscoveredDatabase {
  /** Short (12 character) container id. */
  containerId: string;
  containerName: string;
  image: string;
  /** null when the container is a database Voltius cannot open yet. */
  engine: ServerEngine | null;
  unsupported?: UnsupportedKind;
  /** Suggested profile name. */
  name: string;
  /** Suggested folder: the Coolify project, otherwise the SSH host's name. */
  folder: string;
  environment: Environment;
  /** Address as seen from the SSH host. Empty when none was found. */
  host: string;
  port: number;
  reachableVia: "published" | "network" | "none";
  networkName?: string;
  /** Traffic from the SSH host to `host` stays on that machine (TLS may be off). */
  trafficStaysOnHost: boolean;
  database: string;
  user: string;
  /** null when the container environment holds no usable password. */
  password: string | null;
  coolify?: { project?: string; environment?: string; resource?: string };
  warnings: DiscoveryWarning[];
}

export type DockerFailure = "missing" | "permission" | "daemon" | "other";

/** Quotes `text` for a POSIX shell. */
function shellQuote(text: string): string {
  return "'" + text.replace(/'/g, "'\\''") + "'";
}

/**
 * One round trip: list running containers and inspect them. Wrapped in `sh -c`
 * so it behaves the same under fish, zsh or bash login shells.
 */
export function discoveryCommand(): string {
  const script = [
    `command -v docker >/dev/null 2>&1 || { echo ${NO_DOCKER_MARKER} >&2; exit 127; }`,
    "ids=$(docker ps -q) || exit $?",
    'if [ -z "$ids" ]; then echo "[]"; exit 0; fi',
    "docker inspect $ids || exit $?",
    // Network drivers tell whether a container address is local to this host.
    `echo ${NETWORKS_MARKER}`,
    "docker network ls --format '{{.Name}} {{.Driver}}' 2>/dev/null || true",
  ].join("\n");
  return "sh -c " + shellQuote(script);
}

const NETWORKS_MARKER = "__VOLTIUS_NETWORKS__";
/** Drivers whose container addresses are only reachable on this host. */
const HOST_LOCAL_DRIVERS = new Set(["bridge", "host"]);

/** Splits the discovery output into the inspect JSON and network name → driver. */
export function splitDiscoveryOutput(output: string): { json: string; drivers: Map<string, string> } {
  const at = output.search(new RegExp("^" + NETWORKS_MARKER + "\\s*$", "m"));
  if (at < 0) return { json: output, drivers: new Map() };
  const drivers = new Map<string, string>();
  for (const line of output.slice(at + NETWORKS_MARKER.length).split(/\r?\n/)) {
    const [name, driver] = line.trim().split(/\s+/);
    if (name && driver) drivers.set(name, driver);
  }
  return { json: output.slice(0, at), drivers };
}

/**
 * True when traffic from the SSH host to this address never leaves the
 * machine: a published port (bound on the host itself), the host network, or a
 * bridge network. Overlay, macvlan and unknown networks may cross the LAN.
 */
function staysOnHost(address: Address, drivers: ReadonlyMap<string, string>): boolean {
  if (address.reachableVia === "published") return true;
  if (address.reachableVia !== "network") return false;
  if (address.networkName === "host") return true;
  return HOST_LOCAL_DRIVERS.has(drivers.get(address.networkName ?? "") ?? "");
}

/** Classifies a failed discovery run so the UI can explain the fix. */
export function classifyDockerFailure(stderr: string, code: number | null): DockerFailure {
  const text = stderr.toLowerCase();
  if (stderr.includes(NO_DOCKER_MARKER) || code === 127 || text.includes("command not found"))
    return "missing";
  if (text.includes("permission denied") && text.includes("docker")) return "permission";
  if (text.includes("cannot connect to the docker daemon") || text.includes("is the docker daemon running"))
    return "daemon";
  return "other";
}

/** stderr without the internal marker, trimmed for display. */
export function failureDetail(stderr: string): string {
  return stderr.replace(NO_DOCKER_MARKER, "").trim().slice(0, 2000);
}

type JsonObject = Record<string, unknown>;
const obj = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
const str = (value: unknown) => (typeof value === "string" ? value : "");

interface Address {
  host: string;
  port: number;
  reachableVia: DiscoveredDatabase["reachableVia"];
  networkName?: string;
}

const ANY_HOST = new Set(["", "0.0.0.0", "::", "[::]"]);

function publishedAddress(ports: JsonObject, port: number): Address | null {
  const bindings = ports[port + "/tcp"];
  if (!Array.isArray(bindings)) return null;
  for (const binding of bindings) {
    const hostPort = validPort(str(obj(binding).HostPort));
    if (!hostPort) continue;
    const hostIp = str(obj(binding).HostIp);
    return {
      host: ANY_HOST.has(hostIp) ? "127.0.0.1" : hostIp,
      port: hostPort,
      reachableVia: "published",
    };
  }
  return null;
}

function networkAddress(networks: JsonObject, port: number, mode: string): Address {
  for (const [name, value] of Object.entries(networks)) {
    const ip = str(obj(value).IPAddress);
    if (ip) return { host: ip, port, reachableVia: "network", networkName: name };
  }
  if (mode === "host" || "host" in networks)
    return { host: "127.0.0.1", port, reachableVia: "network", networkName: "host" };
  return { host: "", port, reachableVia: "none" };
}

export function addressOf(container: JsonObject, port: number): Address {
  const settings = obj(container.NetworkSettings);
  const published = publishedAddress(obj(settings.Ports), port);
  if (published) return published;
  const mode = str(obj(container.HostConfig).NetworkMode);
  return networkAddress(obj(settings.Networks), port, mode);
}

// ---------------------------------------------------------------------------
// Naming

function coolifyInfo(labels: Record<string, string>) {
  if (labels["coolify.managed"] !== "true" && !labels["coolify.type"] && !labels["coolify.projectName"])
    return undefined;
  return {
    project: labels["coolify.projectName"] || undefined,
    environment: labels["coolify.environmentName"] || undefined,
    resource: labels["coolify.resourceName"] || labels["coolify.name"] || undefined,
  };
}

function suggestedName(containerName: string, coolify: DiscoveredDatabase["coolify"]) {
  if (!coolify?.resource) return containerName;
  return coolify.project ? coolify.project + " · " + coolify.resource : coolify.resource;
}

// ---------------------------------------------------------------------------
// Parsing

function stringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(obj(value))) if (typeof item === "string") out[key] = item;
  return out;
}

function baseRow(container: JsonObject, hostName: string) {
  const config = obj(container.Config);
  const labels = stringRecord(config.Labels);
  const coolify = coolifyInfo(labels);
  const containerName = str(container.Name).replace(/^\//, "") || str(container.Id).slice(0, 12);
  return {
    containerId: str(container.Id).slice(0, 12),
    containerName,
    image: str(config.Image),
    name: suggestedName(containerName, coolify),
    folder: coolify?.project ?? hostName,
    environment: guessEnvironment(coolify?.environment ?? ""),
    coolify,
    env: envMap(config.Env),
    running: obj(container.State).Running !== false,
  };
}

function parseContainer(
  container: JsonObject,
  hostName: string,
  drivers: ReadonlyMap<string, string>,
): DiscoveredDatabase | null {
  const base = baseRow(container, hostName);
  const kind = classifyImage(base.image);
  if (!kind) return null;
  const common = {
    containerId: base.containerId,
    containerName: base.containerName,
    image: base.image,
    name: base.name,
    folder: base.folder,
    environment: base.environment,
    coolify: base.coolify,
  };
  if ("unsupported" in kind)
    return {
      ...common,
      engine: null,
      unsupported: kind.unsupported,
      host: "",
      port: 0,
      reachableVia: "none",
      trafficStaysOnHost: false,
      database: "",
      user: "",
      password: null,
      warnings: [],
    };
  const credentials = credentialsFor(kind.engine, base.env);
  const address = addressOf(container, internalPort(kind.engine, base.env));
  const warnings: DiscoveryWarning[] = [];
  if (credentials.password === null)
    warnings.push(credentials.passwordFile ? "password-file" : "no-password");
  if (address.reachableVia === "none") warnings.push("no-address");
  if (!base.running) warnings.push("not-running");
  return {
    ...common,
    engine: kind.engine,
    ...address,
    trafficStaysOnHost: staysOnHost(address, drivers),
    database: credentials.database,
    user: credentials.user,
    password: credentials.password,
    warnings,
  };
}

/**
 * Parses the discovery output (`docker inspect` JSON, optionally followed by
 * the network list). Throws with a readable message on invalid JSON.
 */
export function parseInspect(output: string, hostName: string): DiscoveredDatabase[] {
  const { json, drivers } = splitDiscoveryOutput(output);
  let data: unknown;
  try {
    data = JSON.parse(json.trim() || "[]");
  } catch {
    throw new Error("docker inspect returned output that is not JSON.");
  }
  if (!Array.isArray(data)) throw new Error("docker inspect returned an unexpected shape.");
  const rows = data
    .map((item) => parseContainer(obj(item), hostName, drivers))
    .filter((row): row is DiscoveredDatabase => row !== null);
  return rows.sort(
    (a, b) =>
      Number(a.engine === null) - Number(b.engine === null) || a.name.localeCompare(b.name),
  );
}

// ---------------------------------------------------------------------------
// Duplicates

export interface EndpointLike {
  route: string;
  host: string;
  port: number;
  database: string;
  user: string;
}

/** Identity of a server endpoint for duplicate detection. */
export function endpointKey(endpoint: EndpointLike): string {
  return [
    endpoint.route,
    endpoint.host.trim().toLowerCase(),
    String(endpoint.port),
    endpoint.database,
    endpoint.user,
  ].join("\u0000");
}

/** Container ids whose endpoint already exists in `saved`. */
export function duplicateIds(
  found: DiscoveredDatabase[],
  route: string,
  saved: EndpointLike[],
): Set<string> {
  const keys = new Set(saved.map(endpointKey));
  return new Set(
    found
      .filter((row) => row.engine && keys.has(endpointKey({ ...row, route })))
      .map((row) => row.containerId),
  );
}
