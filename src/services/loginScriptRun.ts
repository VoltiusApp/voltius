import { onSessionOutput } from "@/services/sessionInput";
import { snippetInject } from "@/services/snippetInject";
import { createLoginScriptEngine } from "@/services/loginScripts";
import { createTextDecoder } from "@/utils/terminalEncoding";
import { logFailure } from "@/lib/logger";
import type { LoginScript } from "@/types";

export interface LoginScriptRun {
  /** Start matching once the SSH connection is up; output before this is buffered. */
  start(): void;
  cancel(): void;
}

/** How long an unmatched Expect may stay armed after the connection is up. */
export const LOGIN_SCRIPT_TIMEOUT_MS = 30_000;

const reportError = logFailure("login scripts");

/** Subscribes to a session's output before it dials, so prompt output is not missed.
 *  Call start() after the connection is established. */
export async function armLoginScriptRun(
  sessionId: string,
  scripts: LoginScript[],
  encoding: string | undefined,
): Promise<LoginScriptRun> {
  let cancelled = false;
  let stopped = false;
  let started = false;
  let unlisten: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const decoder = createTextDecoder(encoding);
  let sendChain: Promise<unknown> = Promise.resolve();

  const stopListening = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    unlisten?.();
    unlisten = undefined;
  };

  const engine = createLoginScriptEngine(scripts, (text) => {
    sendChain = sendChain
      .then(() => {
        if (cancelled) return;
        return snippetInject(sessionId, "ssh", text, true);
      })
      .catch(reportError);
  }, stopListening);

  try {
    unlisten = await onSessionOutput(sessionId, "ssh", (data) => {
      if (cancelled || stopped) return;
      const text = decoder.decode(data, { stream: true });
      if (text) engine.feed(text);
    });
  } catch (e) {
    reportError(e);
    return { start() {}, cancel() {} };
  }
  if (cancelled) {
    unlisten();
    return { start() {}, cancel() {} };
  }
  return {
    start() {
      if (cancelled || stopped || started) return;
      started = true;
      engine.start();
      if (!stopped) timer = setTimeout(stopListening, LOGIN_SCRIPT_TIMEOUT_MS);
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      stopListening();
    },
  };
}
