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

export type PairEndpoint = HostRef & { path: string };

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
  return host && typeof e.path === "string" ? { ...host, path: e.path } : null;
}

function parsePair(r: Record<string, unknown>): SyncedPair | null {
  if (typeof r.updatedAt !== "string") return null;
  const clock: RowClock = { updatedAt: r.updatedAt };
  if (typeof r.deletedAt === "string" && r.deletedAt) clock.deletedAt = r.deletedAt;
  if (!isAliveRow(clock)) return clock;
  const left = parseEndpoint(r.left);
  const right = parseEndpoint(r.right);
  return typeof r.name === "string" && r.name && left && right ? { name: r.name, left, right, ...clock } : null;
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

function refKey(ref: HostRef): string {
  if (ref.kind === "local") return `local:${ref.wslDistro ?? ""}`;
  return ref.kind === "device" ? `device:${ref.deviceId}` : `remote:${ref.connectionId}`;
}

export const sameHostRef = (a: HostRef, b: HostRef): boolean => refKey(a) === refKey(b);

export const sameEndpoint = (a: PairEndpoint, b: PairEndpoint): boolean => sameHostRef(a, b) && a.path === b.path;

export const sameEnds = (a: PairEnds, b: PairEnds): boolean => PAIR_SIDES.every((side) => sameEndpoint(a[side], b[side]));

export const sameHosts = (a: PairEnds, b: PairEnds): boolean => PAIR_SIDES.every((side) => sameHostRef(a[side], b[side]));

export interface HostSources {
  connections: Connection[];
  devices: MyDevice[];
  wslDistros: string[];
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

/** Both hosts of a pair, or null when this device lacks one of them. */
export function pairHosts(pair: PairEnds, sources: HostSources): PairHosts | null {
  const left = resolveHost(pair.left, sources);
  const right = resolveHost(pair.right, sources);
  return left && right ? { left, right } : null;
}

export function namesTeamHost(pair: PairEnds, isTeamConnection: (connectionId: string) => boolean): boolean {
  return PAIR_SIDES.some((side) => {
    const end = pair[side];
    return end.kind === "remote" && isTeamConnection(end.connectionId);
  });
}
