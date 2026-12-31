import { CAN_OPEN_CHECKOUT } from "@/services/distribution";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@/lib/invoke";
import { isDefaultServer } from "@/utils/serverInstance";

export async function openPortal(options: { upgrade?: "teams" | "business" } = {}): Promise<boolean> {
  if (!CAN_OPEN_CHECKOUT) return false;
  const [serverUrl, jwt] = await Promise.all([
    invoke<string | null>("keychain_get", { key: "server_url" }).catch(() => null),
    invoke<string | null>("keychain_get", { key: "jwt" }).catch(() => null),
  ]);
  // app.voltius.app only knows cloud accounts; a self-hosted token must never leave its own server.
  const params: string[] = [];
  if (jwt && serverUrl && isDefaultServer(serverUrl)) params.push(`token=${encodeURIComponent(jwt)}`);
  if (options.upgrade) params.push(`upgrade=${options.upgrade}`);
  const url = `https://app.voltius.app/account${params.length ? `?${params.join("&")}` : ""}`;
  return openUrl(url).then(() => true, () => false);
}
