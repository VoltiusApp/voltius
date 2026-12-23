import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import type { AuthPromptHop } from "@/services/authPrompt";
import { resolveKnownHostConflict } from "@/services/knownHosts";
import type { BackendErrorCode } from "@/services/backendErrors";
import type {
  HostKeyConflictAction,
  HostKeyConflictEvent,
  Step,
  StepConfig,
  StepEvent,
} from "./types";
import { activateStep, createSteps, failedStepFor, markErrorStep } from "./utils";

export function useConnectionSteps({
  status,
  errorCode,
  stepConfigs,
  stepEventName,
}: {
  status: "connecting" | "connected" | "error" | "disconnected";
  errorCode?: BackendErrorCode;
  stepConfigs: readonly StepConfig[];
  stepEventName: string;
}): { steps: Step[]; visible: boolean } {
  const [steps, setSteps] = useState<Step[]>(() => createSteps(stepConfigs));
  const [visible, setVisible] = useState(true);
  const lastActivatedRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const unlisten = listen<StepEvent>(stepEventName, (event) => {
      if (cancelled) return;
      lastActivatedRef.current = event.payload.step;
      setSteps((currentSteps) => activateStep(
        currentSteps,
        stepConfigs,
        event.payload.step,
        event.payload.detail,
      ));
    });

    return () => {
      cancelled = true;
      void unlisten.then((fn) => fn());
    };
  }, [stepEventName, stepConfigs]);

  useEffect(() => {
    if (status === "connecting") {
      setSteps(createSteps(stepConfigs));
      setVisible(true);
      lastActivatedRef.current = null;
      return;
    }
    if (status === "connected") {
      setSteps((currentSteps) => currentSteps.map((step) => ({ ...step, status: "done" })));
      const timer = setTimeout(() => setVisible(false), 300);
      return () => clearTimeout(timer);
    }
    if (status === "error") {
      const failed = failedStepFor(errorCode, stepConfigs);
      setSteps((currentSteps) => failed
        ? markErrorStep(activateStep(currentSteps, stepConfigs, failed), failed)
        : markErrorStep(currentSteps, lastActivatedRef.current));
    }
  }, [status, errorCode, stepConfigs]);

  return { steps, visible };
}

export function useHostKeyConflict({
  sessionId,
  status,
  conflictEventName,
}: {
  sessionId: string;
  status: "connecting" | "connected" | "error" | "disconnected";
  conflictEventName?: string;
}): {
  conflict: HostKeyConflictEvent | null;
  resolving: boolean;
  resolveConflict: (action: HostKeyConflictAction) => Promise<void>;
} {
  const [conflict, setConflict] = useState<HostKeyConflictEvent | null>(null);
  const [resolving, setResolving] = useState(false);

  useEffect(() => {
    if (!conflictEventName) return;

    let cancelled = false;
    const unlisten = listen<HostKeyConflictEvent>(conflictEventName, (event) => {
      if (cancelled || event.payload.session_id !== sessionId) return;
      setConflict(event.payload);
    });

    return () => {
      cancelled = true;
      void unlisten.then((fn) => fn());
    };
  }, [conflictEventName, sessionId]);

  useEffect(() => {
    if (status === "connecting" || status === "error") {
      setConflict(null);
    }
  }, [status]);

  async function resolveConflict(action: HostKeyConflictAction): Promise<void> {
    if (resolving) return;
    setResolving(true);
    try {
      await resolveKnownHostConflict(sessionId, action);
    } finally {
      setConflict(null);
      setResolving(false);
    }
  }

  return { conflict, resolving, resolveConflict };
}

/** Which machine a sign-in question is about. */
export function useAskingHost({ host, jump_index }: AuthPromptHop): string {
  const { t } = useTranslation();
  return jump_index === null
    ? t("terminal.overlay.authQuestion.host", { host })
    : t("terminal.overlay.authQuestion.jumpHost", { host });
}
