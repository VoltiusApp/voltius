import { invoke } from "@/lib/invoke";
import { findAnyKey } from "@/stores/keyStore";
import type { CertificateInfo } from "@/services/credentialLogic";

export const keyCertificate = (keyId: string): string | undefined => findAnyKey(keyId)?.certificate;

/** Null when the backend cannot read the certificate. */
export async function certificateInfo(certificate: string, publicKey?: string): Promise<CertificateInfo | null> {
  return invoke<CertificateInfo>("ssh_certificate_info", { certificate, publicKey: publicKey || null }).catch(() => null);
}
