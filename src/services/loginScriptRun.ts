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

const reportError = logFailure("login scripts");

/** Subscribes to a session's output before it dials, so prompt output is not missed.
 *  Call start() after the connection is established. */
export async function armLoginScriptRun(
  sessionId: string,
  scripts: LoginScript[],
  encoding: string | undefined,
): Promise<LoginScriptRun> {
  let cancelled = false;
  let started = false;
  let unlisten: (() => void) | undefined;
  const decoder = createTextDecoder(encoding);
  let sendChain: Promise<unknown> = Promise.resolve();
  const engine = createLoginScriptEngine(scripts, (text) => {
    sendChain = sendChain
      .then(() => snippetInject(sessionId, "ssh", text, true))
      .catch(reportError);
  });
  try {
    unlisten = await onSessionOutput(sessionId, "ssh", (data) => {
      if (cancelled) return;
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
      if (cancelled || started) return;
      started = true;
      engine.start();
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      unlisten?.();
      unlisten = undefined;
    },
  };
}
