import i18n from "@/i18n";
import { getServerUrl } from "@/services/authTokens";
import { base64ToByteArray } from "@/services/teamVaultSyncCore";
import { BlobDecryptError, decryptBlob, fetchWithAuth, sessionBlobKeys, type BlobPayload } from "@/services/sync";

export interface VaultVersion {
  id: string;
  capturedAt: string;
  deviceId: string;
  reason: "auto" | "pre_restore";
  sizeBytes: number;
}

export class VaultHistoryPaymentRequired extends Error {
  constructor() {
    super("Vault history requires a Pro plan");
    this.name = "VaultHistoryPaymentRequired";
  }
}

export class VaultVersionExpired extends Error {
  constructor() {
    super("This vault version has expired");
    this.name = "VaultVersionExpired";
  }
}

async function getJson(path: string, notFound?: () => Error): Promise<any> {
  const serverUrl = await getServerUrl();
  if (!serverUrl) throw new Error(i18n.t("common.error.notConnectedToServer"));
  const res = await fetchWithAuth(`${serverUrl}${path}`, { method: "GET" });
  if (res.status === 402) throw new VaultHistoryPaymentRequired();
  if (res.status === 404 && notFound) throw notFound();
  if (!res.ok) throw new Error(i18n.t("common.error.serverError", { status: res.status }));
  return res.json();
}

export async function listVersions(): Promise<VaultVersion[]> {
  const { versions } = await getJson("/v1/sync/versions");
  return (versions ?? []).map((v: any) => ({
    id: v.id,
    capturedAt: v.captured_at,
    deviceId: v.device_id,
    reason: v.reason,
    sizeBytes: v.size_bytes,
  }));
}

export async function loadVersion(
  id: string,
): Promise<{ payload: BlobPayload; capturedAt: string } | { unreadable: true; capturedAt: string }> {
  const { blob, captured_at: capturedAt } = await getJson(`/v1/sync/versions/${encodeURIComponent(id)}`, () => new VaultVersionExpired());
  try {
    return { payload: await decryptBlob(sessionBlobKeys(), base64ToByteArray(blob)), capturedAt };
  } catch (e) {
    if (e instanceof BlobDecryptError) return { unreadable: true, capturedAt };
    throw e;
  }
}
