import i18n from "@/i18n";
import type { StepConfig } from "./types";

// Labels are resolved at call time (not module load) so they reflect the
// active language; the `id`s are matched by value elsewhere (hooks.ts,
// utils.ts) and must stay untranslated.
export const WAKE_STEP = "waking";

const wakeStep = (): StepConfig => ({ id: WAKE_STEP, label: i18n.t("terminal.overlay.steps.waking"), lazy: true });
const knockSteps = (knocks: boolean): StepConfig[] =>
  knocks ? [{ id: "knocking", label: i18n.t("terminal.overlay.steps.portKnock") }] : [];
const tcpStep = (): StepConfig => ({ id: "tcp_connected", label: i18n.t("terminal.overlay.steps.tcpConnection") });
const handshakeStep = (): StepConfig => ({ id: "handshake", label: i18n.t("terminal.overlay.steps.sshHandshake") });
const authStep = (): StepConfig => ({ id: "authenticating", label: i18n.t("terminal.overlay.steps.authenticating") });

export function getSshSteps(knocks = false): StepConfig[] {
  return [
    wakeStep(),
    ...knockSteps(knocks),
    tcpStep(),
    handshakeStep(),
    authStep(),
    { id: "opening_shell", label: i18n.t("terminal.overlay.steps.openingShell") },
  ];
}

export function getLocalSteps(): StepConfig[] {
  return [{ id: "opening_shell", label: i18n.t("terminal.overlay.steps.openingShell") }];
}

export function getSftpSteps(): StepConfig[] {
  return [
    wakeStep(),
    tcpStep(),
    handshakeStep(),
    authStep(),
    { id: "sftp_subsystem", label: i18n.t("terminal.overlay.steps.sftpSubsystem") },
  ];
}

/** The database's own sign-in is "authenticating"; jump hosts report under "tcp_connected". */
export function getDatabaseSteps(knocks = false, container = false, socket = false): StepConfig[] {
  const resolve: StepConfig[] = container ? [{ id: "resolving_container", label: i18n.t("database.discover.resolveStep") }] : [];
  const open: StepConfig[] = socket ? [{ id: "opening_socket", label: i18n.t("database.form.socketStep") }] : [];
  return [wakeStep(), ...knockSteps(knocks), tcpStep(), ...resolve, ...open, authStep()];
}

/** Telnet has no handshake or sign-in of its own: the server's prompts show in the terminal. */
export function getTelnetSteps(knocks = false): StepConfig[] {
  return [wakeStep(), ...knockSteps(knocks), tcpStep()];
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
