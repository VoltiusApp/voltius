// A server's sign-in questions the backend can't answer (keyboard-interactive):
// filled from a stored TOTP secret, shown to the user, or refused. The listener
// lives as long as the connect call, not as long as an overlay is on screen, so
// a question is never left waiting for a UI that isn't there.

import { invoke } from "@/lib/invoke";
import { listen } from "@tauri-apps/api/event";
import type { Connection } from "@/types";
import { parseTotpSecret, totpCode, totpWindow, type TotpParams } from "./totp";

export type PromptKindTag = "password" | "code" | "other";

export interface AuthPromptItem {
  text: string;
  echo: boolean;
  kind: PromptKindTag;
}

export interface AuthPromptHop {
  host: string;
  port: number;
  /** null: the target host; otherwise the jump host at that index. */
  jump_index: number | null;
}

/** Mirrors `AuthPromptEvent` in src-tauri/src/ssh/auth_prompt.rs. */
export interface AuthPromptEvent {
  session_id: string;
  hop: AuthPromptHop;
  name: string;
  instruction: string;
  prompts: AuthPromptItem[];
  /** Set when nothing is asked: the SSH agent waits for a touch, a PIN or a confirmation, or no longer does. */
  agent?: "waiting" | "done";
}

/** `background`: nobody started this connect, so it may fill a code but never ask. */
export type PromptMode = "interactive" | "background";

export interface DecideContext {
  mode: PromptMode;
  totp: TotpParams | null;
  autofill: boolean;
  /** Which secret the code comes from, for the one-code-per-window rule. */
  key: string;
  lastWindow: (key: string) => number | undefined;
  markWindow: (key: string, window: number) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export type Decision = { kind: "answer"; answers: string[] } | { kind: "dialog" } | { kind: "refuse" };

/** A code from `totp` for `key`, never one already sent. The window is claimed before
 *  waiting, so sign-ins running at once each take their own (one after another). */
async function freshCode(totp: TotpParams, key: string, ctx: DecideContext): Promise<string> {
  const current = totpWindow(totp, ctx.now());
  const last = ctx.lastWindow(key);
  const window = last === undefined ? current : Math.max(current, last + 1);
  ctx.markWindow(key, window);
  if (window > current) await ctx.sleep(window * totp.period * 1000 - ctx.now());
  return totpCode(totp, window);
}

export async function decideAnswers(ev: AuthPromptEvent, ctx: DecideContext): Promise<Decision> {
  const loneCode = ev.prompts.length === 1 && ev.prompts[0].kind === "code";
  if (loneCode && ctx.totp && ctx.autofill) {
    return { kind: "answer", answers: [await freshCode(ctx.totp, ctx.key, ctx)] };
  }
  return ctx.mode === "interactive" ? { kind: "dialog" } : { kind: "refuse" };
}

export const answerAuthPrompt = (id: string, answers: string[] | null): Promise<void> =>
  invoke("auth_prompt_answer", { sessionId: id, answers });

/** Refuses the open question of `id`, or the next one it would ask. */
export const cancelAuthPrompt = (id: string): Promise<void> => invoke("auth_prompt_cancel", { sessionId: id });

/** Stops the one-shot connection `id` and refuses its open sign-in question, if any. */
export async function cancelConnect(id: string): Promise<void> {
  await Promise.all([invoke("connect_cancel", { id }), cancelAuthPrompt(id)]);
}

// Counted: a restore and a retry of one session can overlap.
const backgroundIds = new Map<string, number>();

/** Whether a connect for `id` runs in the background right now. */
export const isInBackground = (id: string): boolean => backgroundIds.has(id);

/** Runs a connect nobody asked for right now (auto-reconnect, restore at launch): it never opens a dialog. */
export async function inBackground<T>(id: string, run: () => Promise<T>): Promise<T> {
  backgroundIds.set(id, (backgroundIds.get(id) ?? 0) + 1);
  try {
    return await run();
  } finally {
    const left = (backgroundIds.get(id) ?? 1) - 1;
    if (left > 0) backgroundIds.set(id, left);
    else backgroundIds.delete(id);
  }
}

const usedWindows = new Map<string, number>();

export interface TotpSource {
  key: string;
  params: TotpParams;
  autofill: boolean;
}

/** The secret for the machine asking: its host's, then that host's identity's. Personal vaults only. */
export async function totpSourceFor(conn: Connection | undefined, hop: AuthPromptHop): Promise<TotpSource | null> {
  const [{ useConnectionStore }, { useIdentityStore }, { getSecret }, { teamIdOfVault }, keys, { decodeStoredTotp }] =
    await Promise.all([
      import("@/stores/connectionStore"),
      import("@/stores/identityStore"),
      import("@/services/vault"),
      import("@/services/secretRouting"),
      import("@/services/teamVaultSecretKeys"),
      import("@/services/totpSecret"),
    ]);
  const jumpId = hop.jump_index === null ? null : conn?.jump_hosts?.[hop.jump_index]?.connection_id;
  const target =
    hop.jump_index === null ? conn : jumpId ? useConnectionStore.getState().connections.find((c) => c.id === jumpId) : undefined;
  if (!target || teamIdOfVault(target.vault_id)) return null;
  const read = async (key: string, storedKey: string): Promise<TotpSource | null> => {
    const stored = decodeStoredTotp(await getSecret(storedKey).catch(() => null));
    const params = stored && parseTotpSecret(stored.secret);
    return stored && params ? { key, params, autofill: stored.autofill } : null;
  };
  const own = await read(`connection:${target.id}`, keys.totpKey(target.id));
  if (own) return own;
  const identity = target.identity_id
    ? useIdentityStore.getState().identities.find((i) => i.id === target.identity_id)
    : undefined;
  if (!identity || teamIdOfVault(identity.vault_id)) return null;
  return read(`identity:${identity.id}`, keys.identityTotpKey(identity.id));
}

function contextFor(source: TotpSource | null, mode: PromptMode): DecideContext {
  return {
    mode,
    totp: source?.params ?? null,
    autofill: source?.autofill ?? false,
    key: source?.key ?? "",
    lastWindow: (k) => usedWindows.get(k),
    markWindow: (k, w) => void usedWindows.set(k, w),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
  };
}

/** A code for the dialog's "insert code" button, under the same one-per-window rule. */
export function codeFiller(source: TotpSource): () => Promise<string> {
  return () => freshCode(source.params, source.key, contextFor(source, "interactive"));
}

type AuthPromptEventPrefix = "ssh-auth-prompt" | "sftp-auth-prompt";

/** `interactive`: the caller renders `id`'s connection overlay, so a question may open a dialog there. */
export function withConnectPrompts<T>(
  eventPrefix: AuthPromptEventPrefix,
  id: string,
  conn: Connection,
  interactive: boolean,
  run: () => Promise<T>,
): Promise<T> {
  const answered = () => withAuthPrompts(eventPrefix, id, () => conn, run);
  return interactive ? answered() : inBackground(id, answered);
}

/** Answers `{eventPrefix}-{id}` questions while `run` connects. */
export async function withAuthPrompts<T>(
  eventPrefix: AuthPromptEventPrefix,
  id: string,
  connection: () => Connection | undefined | Promise<Connection | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const { useAuthPromptStore } = await import("@/stores/authPromptStore");
  const handle = async (ev: AuthPromptEvent) => {
    // Shown in the background too: the key blinks, and only the user can touch it.
    if (ev.agent === "waiting") return useAuthPromptStore.getState().open(id, { event: ev, fillCode: null });
    if (ev.agent) return useAuthPromptStore.getState().close(id);
    try {
      const source = await totpSourceFor(await connection(), ev.hop);
      const mode: PromptMode = isInBackground(id) ? "background" : "interactive";
      const decision = await decideAnswers(ev, contextFor(source, mode));
      if (decision.kind === "dialog") {
        useAuthPromptStore.getState().open(id, { event: ev, fillCode: source ? codeFiller(source) : null });
      } else {
        await answerAuthPrompt(id, decision.kind === "answer" ? decision.answers : null);
      }
    } catch {
      // Never leave the backend waiting on a question nobody will answer.
      await answerAuthPrompt(id, null).catch(() => {});
    }
  };
  // Outside Tauri (unit tests) there is no event bus; the connect itself is unaffected.
  const unlisten = await listen<AuthPromptEvent>(`${eventPrefix}-${id}`, (e) => void handle(e.payload)).catch(
    () => () => {},
  );
  try {
    return await run();
  } finally {
    unlisten();
    useAuthPromptStore.getState().close(id);
  }
}
