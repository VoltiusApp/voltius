import { onSessionOutput } from "@/services/sessionInput";
import { typeText } from "@/services/typeText";
import { createLoginScriptEngine, type LoginScriptEngine, type LoginScriptStep, type LoginScriptStopReason } from "@/services/loginScripts";
import { appToast } from "@/services/appToast";
import { createTextDecoder } from "@/utils/terminalEncoding";
import { logFailure } from "@/lib/logger";
import i18n from "@/i18n";
import type { TerminalSession } from "@/types";

export interface LoginScriptRun {
  /** Start matching once the connection is up; output before this is buffered. */
  start(): void;
  cancel(): void;
}

/** How long an unmatched Expect may stay armed after the connection is up. */
export const LOGIN_SCRIPT_TIMEOUT_MS = 30_000;

const reportError = logFailure("login scripts");

/** Subscribes to a session's output before it dials, so prompt output is not missed.
 *  Call start() after the connection is established. */
export async function armLoginScriptRun(
  session: Pick<TerminalSession, "id" | "type">,
  scripts: LoginScriptStep[],
  encoding: string | undefined,
  hostLabel: string,
): Promise<LoginScriptRun> {
  let cancelled = false;
  let stopped = false;
  let started = false;
  let unlisten: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let engine: LoginScriptEngine | undefined;
  const decoder = createTextDecoder(encoding);
  let sendChain: Promise<unknown> = Promise.resolve();

  const stopListening = (reason?: LoginScriptStopReason) => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    unlisten?.();
    unlisten = undefined;
    engine?.stop();
    if (reason === "timeout") {
      appToast("warning", i18n.t("connections.loginScripts.notifyTimeout", { host: hostLabel }));
    } else if (reason === "invalid") {
      appToast("error", i18n.t("connections.loginScripts.notifyInvalid", { host: hostLabel }));
    } else if (reason === "missing") {
      appToast("error", i18n.t("connections.loginScripts.notifyMissing", { host: hostLabel }));
    }
  };

  engine = createLoginScriptEngine(scripts, (text) => {
    sendChain = sendChain
      .then(() => {
        if (cancelled) return;
        return typeText(session, text, true);
      })
      .catch(reportError);
  }, stopListening);

  try {
    unlisten = await onSessionOutput(session.id, session.type, (data) => {
      if (cancelled || stopped) return;
      const text = decoder.decode(data, { stream: true });
      if (text) engine!.feed(text);
    });
  } catch (e) {
    reportError(e);
    return { start() {}, cancel() {} };
  }
  return {
    start() {
      if (cancelled || stopped || started) return;
      started = true;
      engine!.start();
      if (!stopped) timer = setTimeout(() => stopListening("timeout"), LOGIN_SCRIPT_TIMEOUT_MS);
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      stopListening();
    },
  };
}
