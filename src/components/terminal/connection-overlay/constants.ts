import i18n from "@/i18n";
import type { StepConfig } from "./types";

// Labels are resolved at call time (not module load) so they reflect the
// active language; the `id`s are matched by value elsewhere (hooks.ts,
// utils.ts) and must stay untranslated.
export const WAKE_STEP = "waking";

const wakeStep = (): StepConfig => ({ id: WAKE_STEP, label: i18n.t("terminal.overlay.steps.waking"), lazy: true });

export function getSshSteps(knocks = false): StepConfig[] {
  return [
    wakeStep(),
    ...(knocks ? [{ id: "knocking", label: i18n.t("terminal.overlay.steps.portKnock") }] : []),
    { id: "tcp_connected", label: i18n.t("terminal.overlay.steps.tcpConnection") },
    { id: "handshake", label: i18n.t("terminal.overlay.steps.sshHandshake") },
    { id: "authenticating", label: i18n.t("terminal.overlay.steps.authenticating") },
    { id: "opening_shell", label: i18n.t("terminal.overlay.steps.openingShell") },
  ];
}

export function getSftpSteps(): StepConfig[] {
  return [
    wakeStep(),
    { id: "tcp_connected", label: i18n.t("terminal.overlay.steps.tcpConnection") },
    { id: "handshake", label: i18n.t("terminal.overlay.steps.sshHandshake") },
    { id: "authenticating", label: i18n.t("terminal.overlay.steps.authenticating") },
    { id: "sftp_subsystem", label: i18n.t("terminal.overlay.steps.sftpSubsystem") },
  ];
}

export function getDeviceSteps(name: string): StepConfig[] {
  return [
    { id: "device_dialing", label: i18n.t("fileTransfer.connect.deviceDialing") },
    { id: "device_approval", label: i18n.t("fileTransfer.connect.deviceApproval", { name }), lazy: true },
  ];
}

export function getSerialSteps(): StepConfig[] {
  return [
    { id: "open_port", label: i18n.t("terminal.overlay.steps.openingPort") },
    { id: "ready", label: i18n.t("terminal.overlay.steps.ready") },
  ];
}
