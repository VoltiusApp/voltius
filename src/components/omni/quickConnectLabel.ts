import type { TFunction } from "i18next";
import type { QuickConnectInvalidPort, QuickConnectTarget } from "@/services/quickConnect";
import { DESKTOP_ICON } from "@/lib/conceptIcons";
import { bracketHost } from "@/utils/tunnelFormat";

export type QuickConnectRowIntent = QuickConnectTarget | QuickConnectInvalidPort;

const openAddress = ({ host, port }: { host: string; port: number }, t: TFunction) =>
  t("omni.quickConnect.openWeb", { host: bracketHost(host), port });

export function quickConnectLabel(
  intent: QuickConnectRowIntent,
  t: TFunction,
): { title: string; subtitle: string; icon: string; invalid?: true } {
  switch (intent.kind) {
    case "ssh":
      return {
        title: intent.user
          ? t("omni.quickConnect.connectTo", { user: intent.user, host: intent.host })
          : t("omni.quickConnect.connectToHost", { host: intent.host }),
        subtitle: t("omni.quickConnect.portSsh", { port: intent.port }),
        icon: "lucide:arrow-right",
      };
    case "web":
      return {
        title: openAddress(intent, t),
        subtitle: t("omni.quickConnect.portWeb", { protocol: intent.secure ? "HTTPS" : "HTTP" }),
        icon: "lucide:globe",
      };
    case "desktop":
      return {
        title: openAddress(intent, t),
        subtitle: t("omni.quickConnect.remoteDesktop", { protocol: intent.protocol.toUpperCase() }),
        icon: DESKTOP_ICON,
      };
    case "telnet":
      return {
        title: openAddress(intent, t),
        subtitle: t("omni.quickConnect.telnetConnection"),
        icon: "lucide:cable",
      };
    case "serial":
      return {
        title: t("omni.quickConnect.serialConnection"),
        subtitle: intent.port ?? t("omni.quickConnect.configurePortAndBaud"),
        icon: "lucide:ethernet-port",
      };
    case "local":
      return {
        title: intent.shell ? t("omni.quickConnect.localShellNamed", { shell: intent.shell }) : t("omni.quickConnect.localShell"),
        subtitle: t("omni.quickConnect.openLocalTerminal"),
        icon: "lucide:square-terminal",
      };
    case "invalid-port":
      return {
        title: t("omni.quickConnect.invalidPort"),
        subtitle: t("omni.quickConnect.portRange"),
        icon: "lucide:circle-alert",
        invalid: true,
      };
  }
}
