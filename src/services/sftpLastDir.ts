import type { HostChoice } from "@/components/shared/HostPickerPanel";
import type { SftpDirTarget } from "@/services/useSftpDir";
import { fsHomeDir, fsIsDir, sftpCanonicalize, sftpIsDir, wslHomeDir } from "@/services/sftp";

const STORAGE_KEY = "voltius.sftp.last_dir";

export const sftpDirKey = (target: SftpDirTarget) => ("device" in target ? target.device.deviceId : target.id);

export function hostDirTarget(host: Exclude<HostChoice, { kind: "local" }>): SftpDirTarget {
  return host.kind === "device" ? { device: host.device } : host.connection;
}

function readAll(): Record<string, string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function rememberSftpDir(key: string, dir: string): void {
  const all = readAll();
  if (all[key] === dir) return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...all, [key]: dir })); } catch {}
}

/** Whether `path` is a folder there: on the session's host, or on this machine without one. A failed stat is a no. */
export async function isDirOn(sftpId: string | null, path: string): Promise<boolean> {
  try { return await (sftpId ? sftpIsDir(sftpId, path) : fsIsDir(path)); } catch { return false; }
}

/** The first of `dirs` that is still a folder there, else `home`. */
async function firstDir(sftpId: string | null, dirs: (string | undefined)[], home: Promise<string>): Promise<{ home: string; cwd: string }> {
  const tries = dirs.filter((dir): dir is string => !!dir);
  const [resolved, ...found] = await Promise.all([home, ...tries.map((dir) => isDirOn(sftpId, dir))]);
  const resolvedHome = resolved || "/";
  return { home: resolvedHome, cwd: tries.find((_, i) => found[i]) ?? resolvedHome };
}

/** Where a fresh connection opens: `wanted` (a saved pair's folder), else the folder last listed on this host, else home. */
export const openingSftpDir = (sftpId: string, key: string, wanted?: string) =>
  firstDir(sftpId, [wanted, readAll()[key]], sftpCanonicalize(sftpId, "."));

/** Where this machine's pane opens: `wanted` (a saved pair's folder), else home. */
export const openingLocalDir = (wslDistro?: string, wanted?: string) =>
  firstDir(null, [wanted], wslDistro ? wslHomeDir(wslDistro) : fsHomeDir());
