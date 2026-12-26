// Saved pairs: a host and a folder for each SFTP pane, reopened together. They
// travel in the `sftpPairs` settings section, merged row by row (see `syncedRows`).

import type { HostChoice } from "@/components/shared/HostPickerPanel";
import type { MyDevice } from "@/services/myDevices";
import type { Connection } from "@/types";
import { isAliveRow, parseRows, type RowClock, type SyncedRows } from "@/services/syncedRows";

/** Which host a pane shows, by id: the host's own data stays where it already lives. */
export type HostRef =
  | { kind: "local"; wslDistro?: string }
  | { kind: "remote"; connectionId: string }
  | { kind: "device"; deviceId: string };

/** `os`: the platform a local folder was saved on, as `get_platform` names it. */
export type PairEndpoint = HostRef & { path: string; os?: string };

export interface PairBody {
  name: string;
  left: PairEndpoint;
  right: PairEndpoint;
}

/** A deleted pair keeps its clocks only, so its hosts and folders leave every device's blob. */
export type SyncedPair = RowClock & Partial<PairBody>;

export type PairsSection = SyncedRows<SyncedPair>;

export interface SavedPair extends PairBody {
  id: string;
}

export const PAIR_SIDES = ["left", "right"] as const;
export type PairSide = (typeof PAIR_SIDES)[number];

/** Both sides without a name: what the panes show, or where a pair points. */
export type PairEnds = Pick<PairBody, PairSide>;

const local = (wslDistro?: string) => (wslDistro ? { kind: "local" as const, wslDistro } : { kind: "local" as const });

function parseHostRef(e: Record<string, unknown>): HostRef | null {
  if (e.kind === "local") return local(typeof e.wslDistro === "string" ? e.wslDistro : undefined);
  if (e.kind === "remote" && typeof e.connectionId === "string") return { kind: "remote", connectionId: e.connectionId };
  if (e.kind === "device" && typeof e.deviceId === "string") return { kind: "device", deviceId: e.deviceId };
  return null;
}

function parseEndpoint(value: unknown): PairEndpoint | null {
  if (!value || typeof value !== "object") return null;
  const e = value as Record<string, unknown>;
  const host = parseHostRef(e);
  if (!host || typeof e.path !== "string") return null;
  return host.kind === "local" && typeof e.os === "string" ? { ...host, path: e.path, os: e.os } : { ...host, path: e.path };
}

export function parseEnds(r: Record<string, unknown>): PairEnds | null {
  const left = parseEndpoint(r.left);
  const right = parseEndpoint(r.right);
  return left && right ? { left, right } : null;
}

function parsePair(r: Record<string, unknown>): SyncedPair | null {
  if (typeof r.updatedAt !== "string") return null;
  const clock: RowClock = { updatedAt: r.updatedAt };
  if (typeof r.deletedAt === "string" && r.deletedAt) clock.deletedAt = r.deletedAt;
  if (!isAliveRow(clock)) return clock;
  const ends = parseEnds(r);
  return typeof r.name === "string" && r.name && ends ? { name: r.name, ...ends, ...clock } : null;
}

export const parsePairsSection = (value: unknown): PairsSection => parseRows(value, parsePair);

/** The live pairs, by name. */
export function savedPairs(rows: PairsSection): SavedPair[] {
  return Object.entries(rows)
    .flatMap(([id, { name, left, right }]) => (name && left && right ? [{ id, name, left, right }] : []))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function hostRefOf(host: HostChoice): HostRef {
  if (host.kind === "local") return local(host.wslDistro);
  return host.kind === "device"
    ? { kind: "device", deviceId: host.device.deviceId }
    : { kind: "remote", connectionId: host.connection.id };
}

/** What a pane shows, as a pair saves it: a local folder also records this machine's OS. */
export function endpointOf(host: HostChoice, path: string, os: string | null): PairEndpoint {
  const end = { ...hostRefOf(host), path };
  return host.kind === "local" && !host.wslDistro && os && pathFamily(os) ? { ...end, os } : end;
}

type PathFamily = "windows" | "posix";

const POSIX_PLATFORMS = new Set(["macos", "linux", "android", "ios"]);

function pathFamily(os: string | null | undefined): PathFamily | undefined {
  if (os === "windows") return "windows";
  return os && POSIX_PLATFORMS.has(os) ? "posix" : undefined;
}

// A pair saved before `os` was recorded: a drive letter or a `\\` share is Windows, a leading `/` is not.
const savedPathFamily = ({ os, path }: PairEndpoint): PathFamily | undefined =>
  pathFamily(os) ?? (/^([A-Za-z]:|\\\\)/.test(path) ? "windows" : path.startsWith("/") ? "posix" : undefined);

/** A local folder saved on Windows cannot open on macOS or Linux, nor the reverse. A WSL side is judged by its distro. */
export function savedOnOtherOs(end: PairEndpoint, os: string | null): boolean {
  if (end.kind !== "local" || end.wslDistro) return false;
  const here = pathFamily(os);
  const there = savedPathFamily(end);
  return !!here && !!there && here !== there;
}

function refKey(ref: HostRef): string {
  if (ref.kind === "local") return `local:${ref.wslDistro ?? ""}`;
  return ref.kind === "device" ? `device:${ref.deviceId}` : `remote:${ref.connectionId}`;
}

export const sameHostRef = (a: HostRef, b: HostRef): boolean => refKey(a) === refKey(b);

export const sameEndpoint = (a: PairEndpoint, b: PairEndpoint): boolean => sameHostRef(a, b) && a.path === b.path;

export const sameEnds = (a: PairEnds, b: PairEnds): boolean => PAIR_SIDES.every((side) => sameEndpoint(a[side], b[side]));

export const sameHosts = (a: PairEnds, b: PairEnds): boolean => PAIR_SIDES.every((side) => sameHostRef(a[side], b[side]));

/** The couple of hosts a pair names, the same whichever side each one is on. */
export const hostsKey = (pair: PairEnds): string => PAIR_SIDES.map((side) => refKey(pair[side])).sort().join("|");

export interface HostSources {
  connections: Connection[];
  devices: MyDevice[];
  wslDistros: string[];
  /** This machine's platform, or null while unknown. */
  os: string | null;
}

/** The host an endpoint names, or null when this device does not have it. */
export function resolveHost(ref: HostRef, { connections, devices, wslDistros }: HostSources): HostChoice | null {
  if (ref.kind === "local") return !ref.wslDistro || wslDistros.includes(ref.wslDistro) ? local(ref.wslDistro) : null;
  if (ref.kind === "device") {
    const device = devices.find((d) => d.deviceId === ref.deviceId);
    return device ? { kind: "device", device } : null;
  }
  const connection = connections.find((c) => c.id === ref.connectionId);
  return connection ? { kind: "remote", connection } : null;
}

export type PairHosts = Record<PairSide, HostChoice>;

export type PairUnavailable = "hostUnavailable" | "otherOs";

/** What another screen asks the SFTP page to show: a pair, or a first host whose other side is still to be picked. */
export type PendingPair = { pair: PairEnds; hosts: PairHosts } | { first: Connection };

/** Both hosts of a pair, or why this device cannot open it. */
export function pairHosts(pair: PairEnds, sources: HostSources): PairHosts | PairUnavailable {
  const left = resolveHost(pair.left, sources);
  const right = resolveHost(pair.right, sources);
  if (!left || !right) return "hostUnavailable";
  return PAIR_SIDES.some((side) => savedOnOtherOs(pair[side], sources.os)) ? "otherOs" : { left, right };
}

/** The first saved host a pending pair opens, or undefined between this machine and a device. */
export function pendingConnectionId(pending: PendingPair): string | undefined {
  if ("first" in pending) return pending.first.id;
  return PAIR_SIDES.flatMap((side) => {
    const end = pending.pair[side];
    return end.kind === "remote" ? [end.connectionId] : [];
  })[0];
}

export const namesLocal = (pair: PairEnds): boolean => PAIR_SIDES.some((side) => pair[side].kind === "local");

export function namesTeamHost(pair: PairEnds, isTeamConnection: (connectionId: string) => boolean): boolean {
  return PAIR_SIDES.some((side) => {
    const end = pair[side];
    return end.kind === "remote" && isTeamConnection(end.connectionId);
  });
}
