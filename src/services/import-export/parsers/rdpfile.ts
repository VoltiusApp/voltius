import { importedBundle } from "../formats";
import type { ExportBundle, ImportNotice } from "../formats";
import { desktopConnection, splitHostPort } from "./common";

export const isRdpFile = (text: string) => /^full address:s:/im.test(text);

function settingsOf(text: string): Map<string, string> {
  const settings = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^([^:]+):[sib]:(.*)$/i);
    if (m) settings.set(m[1].trim().toLowerCase(), m[2].trim());
  }
  return settings;
}

// "password 51:b:" is DPAPI-bound to the Windows user who saved the file, so it is not read.
export function bundleFromRdpFile(text: string, fileName?: string): ExportBundle {
  const s = settingsOf(text);
  const { host, port } = splitHostPort(s.get("full address") ?? "");
  if (!host) return importedBundle({});
  const gateway = ["0", "4"].includes(s.get("gatewayusagemethod") ?? "") ? undefined : s.get("gatewayhostname");
  const notices: ImportNotice[] = gateway ? [{ kind: "gateway", text: gateway }] : [];
  const connection = desktopConnection("rdp", {
    name: fileName?.replace(/\.rdp$/i, "") || host,
    host,
    port: port ?? (Number(s.get("server port")) || undefined),
    username: s.get("username"),
    domain: s.get("domain"),
  });
  return importedBundle({ connections: [connection], notices });
}
