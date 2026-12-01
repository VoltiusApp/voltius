import { useKeyStore } from "@/stores/keyStore";

/** A keychain key's OpenSSH certificate, personal or team. */
export function keyCertificate(keyId: string): string | undefined {
  const { keys, teamKeys } = useKeyStore.getState();
  return [...keys, ...Object.values(teamKeys).flat()].find((k) => k.id === keyId)?.certificate;
}

export { isCertificateText } from "@/services/credentialLogic";
