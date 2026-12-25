import { invoke } from "@/lib/invoke";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { onTerminalClosed, onTerminalOutput } from "@/services/terminalOutput";
import { isEnforcedLock, lockedValue, policyRange } from "@/stores/policyStore";
import { preferredShellSetting } from "@/stores/terminalSettingsStore";
import type { ShellOption } from "@/components/layout/newSessionItems";

const SHELL_KEY = preferredShellSetting.key;

let shellsMemo: Promise<ShellOption[]> | undefined;
let shellsPending = false;
let shellsDetected: ShellOption[] | undefined;

export const detectedShells = () => shellsDetected;

export function listLocalShells(refresh = false): Promise<ShellOption[]> {
  if (!shellsMemo || (refresh && !shellsPending)) {
    shellsPending = true;
    const fetched = invoke<ShellOption[]>("local_list_shells")
      .then((shells) => (shellsDetected = shells))
      .catch((e) => {
        if (shellsMemo === fetched) shellsMemo = undefined;
        throw e;
      })
      .finally(() => {
        shellsPending = false;
      });
    shellsMemo = fetched;
  }
  return shellsMemo;
}

export function shellPolicyEntries(): string[] | undefined {
  const lock = lockedValue(SHELL_KEY);
  if (isEnforcedLock(SHELL_KEY) && lock.locked) return typeof lock.value === "string" ? [lock.value] : undefined;
  return policyRange(SHELL_KEY)?.allowed?.filter((e): e is string => typeof e === "string");
}

const matchesEntry = (shell: ShellOption, entry: string) =>
  shell.path === entry || shell.name.toLowerCase() === entry.toLowerCase();

export function allowedShells(shells: ShellOption[], entries = shellPolicyEntries()): ShellOption[] {
  return entries ? shells.filter((s) => entries.some((e) => matchesEntry(s, e))) : shells;
}

const fileNames = (value: string) => {
  const file = value.split(/[\\/]/).pop() ?? value;
  return [file, file.replace(/(.)\.[^.]*$/, "$1")];
};

// Mirrors `shell_allows` in src-tauri/src/policy/mod.rs; src-tauri/src/policy/fixtures/shell.json keeps them in step.
function shellAllows(shells: ShellOption[], entry: string, value: string): boolean {
  const detected = shells.find((s) => matchesEntry(s, value));
  if (detected) return matchesEntry(detected, entry);
  return entry === value || fileNames(value).some((n) => n.toLowerCase() === entry.toLowerCase());
}

export function pickShell(shells: ShellOption[], requested: string | null | undefined, entries = shellPolicyEntries()): ShellOption | undefined {
  const allowed = allowedShells(shells, entries);
  if (!requested) return allowed[0];
  const among = (e: string) => allowed.find((s) => matchesEntry(s, e));
  const entry = entries?.find((e) => shellAllows(shells, e, requested));
  return among(requested) ?? (entry ? among(entry) : undefined) ?? allowed[0];
}

const spawnShell = (shells: ShellOption[], requested: string | undefined, entries: string[] | undefined) =>
  entries ? pickShell(shells, requested, entries)?.path : requested;

export async function policyShell(requested: string | undefined): Promise<string | undefined> {
  const entries = shellPolicyEntries();
  return spawnShell(entries ? await listLocalShells() : [], requested, entries);
}

/** Whether an executable path exists where local commands actually run
 * (on the host, not inside a Flatpak sandbox). */
export function localProgramExists(program: string): Promise<boolean> {
  return invoke<boolean>("local_program_exists", { program });
}

export function effectiveShell(requested: string | null): string | null {
  const entries = shellPolicyEntries();
  return entries && shellsDetected ? spawnShell(shellsDetected, requested ?? undefined, entries) ?? null : requested;
}

const KNOWN_SHELL_NAMES = new Set([
  "sh", "bash", "zsh", "fish", "dash", "ash", "ksh", "mksh", "csh", "tcsh",
  "pwsh", "powershell", "cmd", "nu", "elvish", "xonsh", "wsl",
]);

const executableStem = (value: string) =>
  (value.split(/[\\/]/).pop() ?? value).replace(/\.[^.]*$/, "").toLowerCase();

function shellNameOf(value: string): string | null {
  const stem = executableStem(value);
  return KNOWN_SHELL_NAMES.has(stem) ? stem : null;
}

async function assertCommandAllowed(program: string | undefined): Promise<void> {
  const entries = shellPolicyEntries();
  if (!entries || !program) return;
  const shells = await listLocalShells();
  const detected = shells.find((s) => matchesEntry(s, program));
  if (detected) {
    if (!entries.some((e) => matchesEntry(detected, e))) {
      throw new Error(`Shell "${program}" is not allowed by the shell policy`);
    }
    return;
  }
  const name = shellNameOf(program);
  if (!name) return;
  const allowed = entries.some((entry) => {
    const target = shells.find((s) => matchesEntry(s, entry));
    return executableStem(target?.path ?? entry) === name;
  });
  if (!allowed) {
    throw new Error(`Shell "${program}" is not allowed by the shell policy`);
  }
}

export interface LocalConnectOptions {
  cols?: number;
  rows?: number;
  shell?: string;
  cwd?: string;
  /** Saved hosts only: tracked directory used when no configured cwd exists; not part of approval. */
  fallbackCwd?: string;
  shellIntegration?: boolean;
  args?: string[];
  env?: Record<string, string>;
  keyContent?: string;
  startupCommand?: string;
  /** Saved local host: checks this device's allow list and expands `~` in cwd. */
  savedHost?: boolean;
}

export async function localConnect(
  sessionId: string,
  options: LocalConnectOptions = {},
): Promise<string | undefined> {
  const {
    cols = 80,
    rows = 24,
    shell,
    cwd,
    fallbackCwd,
    shellIntegration,
    args,
    env,
    keyContent,
    startupCommand,
    savedHost,
  } = options;
  // A command tab (args given) runs a fixed executable, not a user shell, so
  // the shell-allowlist policy only rejects it when the program is a shell the
  // policy forbids.
  let spawned: string | undefined;
  if (args === undefined) {
    spawned = await policyShell(shell);
  } else {
    await assertCommandAllowed(shell);
    spawned = shell;
  }
  await invoke("local_connect", {
    sessionId, cols, rows,
    shell: spawned ?? null,
    cwd: cwd ?? null,
    fallbackCwd: fallbackCwd ?? null,
    shellIntegration: shellIntegration ?? null,
    args: args ?? null,
    env: env ?? null,
    keyContent: keyContent ?? null,
    startupCommand: startupCommand ?? null,
    savedHost: savedHost ?? false,
  });
  return spawned;
}

/** Acknowledge that the terminal has subscribed to this session's output.
 *  Releases the backend's startup gate, which replays what the shell wrote
 *  before that. */
export async function localReady(sessionId: string): Promise<void> {
  return invoke("local_ready", { sessionId });
}

export async function localDisconnect(sessionId: string): Promise<void> {
  return invoke("local_disconnect", { sessionId });
}

/** Resolves once the session has no startup command waiting to be typed: false when it was dropped during this wait. */
export async function localStartupSettled(sessionId: string): Promise<boolean> {
  return invoke("local_startup_settled", { sessionId });
}

export async function localSendInput(sessionId: string, data: Uint8Array): Promise<void> {
  return invoke("local_send_input", { sessionId, data: Array.from(data) });
}

export async function localResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("local_resize", { sessionId, cols, rows });
}

export async function onLocalOutput(
  sessionId: string,
  callback: (data: Uint8Array) => void,
): Promise<UnlistenFn> {
  return onTerminalOutput(sessionId, true, callback);
}

export async function onLocalClosed(
  sessionId: string,
  callback: (cleanExit: boolean) => void,
): Promise<UnlistenFn> {
  return onTerminalClosed(sessionId, true, callback);
}

/** Fires when a saved host's startup command was dropped because its prompt marker never arrived. */
export function onLocalStartupSkipped(sessionId: string, callback: () => void): Promise<UnlistenFn> {
  return listen(`local-startup-skipped-${sessionId}`, () => callback());
}
