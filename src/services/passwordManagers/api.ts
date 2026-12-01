// The desktop's password manager CLIs (src-tauri/src/password_managers). Entries are
// read when the user imports or checks; nothing stays connected.

import { invoke } from "@/lib/invoke";

import type { PmManager, PmPasswordManager } from "./managers";

export { PM_MANAGERS, PM_NAMES, unlocksHere, type PmManager, type PmPasswordManager } from "./managers";

export type PmState = "unlocked" | "locked" | "signedOut" | "missing";
export type PmKind = "sshKey" | "login" | "server";

export interface PmItem {
  id: string;
  title: string;
  kind: PmKind;
  vault: string | null;
  updated: string | null;
  host: string | null;
  port: number | null;
  username: string | null;
}

export interface PmSecret {
  username: string | null;
  password: string | null;
  privateKey: string | null;
  publicKey: string | null;
  /** A Base32 secret or an otpauth:// link, as the manager stores it. */
  totp: string | null;
  host: string | null;
  port: number | null;
}

/** `quiet`: a background check, which never prompts (no biometrics, no password). */
export const pmStatus = (manager: PmManager, quiet: boolean): Promise<{ state: PmState }> =>
  invoke("pm_status", { managerId: manager, quiet });

/** Bitwarden only, with the master password the user just typed. */
export const pmUnlock = (manager: PmPasswordManager, password: string): Promise<PmState> =>
  invoke("pm_unlock", { managerId: manager, password });

export const pmList = (manager: PmManager, quiet: boolean): Promise<PmItem[]> =>
  invoke("pm_list", { managerId: manager, quiet });

export const pmRead = (manager: PmManager, id: string, quiet: boolean): Promise<PmSecret> =>
  invoke("pm_read", { managerId: manager, id, quiet });

export const pmLinksLoad = (): Promise<unknown> => invoke("pm_links_load");

export const pmLinksSave = (doc: unknown): Promise<void> => invoke("pm_links_save", { doc });
