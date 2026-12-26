import type { TFunction } from "i18next";
import i18n from "@/i18n";
import { describeError } from "@/services/backendErrors";
import { forwardDetectedPort, setForwardingPaused, type PfSessionState } from "@/services/portForwardingTunnels";
import { PreviewReadOnlyError } from "@/services/previewGuard";
import { notify } from "@/services/saveFile";
import { isAutomaticMode } from "@/utils/detectedPorts";

/** Shows why it failed; a preview refusal has already shown its own toast. */
export async function notifyFailure(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (e) {
    if (!(e instanceof PreviewReadOnlyError)) notify("error", describeError(e, i18n.t));
  }
}

export const forwardOrNotify = (sessionId: string, port: number): Promise<void> =>
  notifyFailure(() => forwardDetectedPort(sessionId, port));

/** The action that stops a host's automatic forwarding, or starts it again. */
export interface ForwardingPause {
  paused: boolean;
  label: string;
  icon: string;
  /** Set where nothing is forwarded automatically. */
  disabledReason?: string;
  toggle: () => Promise<void>;
}

export function forwardingPause(t: TFunction, sessionId: string, state: PfSessionState | undefined): ForwardingPause {
  const paused = !!state?.paused;
  return {
    paused,
    label: t(paused ? "terminal.ports.resumeAuto" : "terminal.ports.pauseAuto"),
    icon: paused ? "lucide:play" : "lucide:pause",
    disabledReason: isAutomaticMode(state?.detect_mode) ? undefined : t("terminal.ports.pauseUnavailable"),
    toggle: () => notifyFailure(() => setForwardingPaused(sessionId, !paused)),
  };
}
