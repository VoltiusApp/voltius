import { describe, expect, it } from "vitest";
import { certificateStatus, identityCredentials, isCertificateText, keyMaterial, resolveCredentials, type CertificateInfo } from "./credentialLogic";

const PEM = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n";
const CERT = "ssh-ed25519-cert-v01@openssh.com AAAAC3 deploy@ca";
const secrets: Record<string, string> = { "key:k1:private": PEM, "key:k1:passphrase": "pp" };
const fetchSecret = async (k: string) => secrets[k] ?? null;
const certificateOf = (id: string) => (id === "k1" ? CERT : undefined);

describe("key material with a certificate", () => {
  it("puts the key's certificate after its private key", async () => {
    expect(await keyMaterial("k1", fetchSecret, certificateOf)).toBe(`${PEM.trimEnd()}\n${CERT}\n`);
  });

  it("is the bare key without a certificate, and nothing without a key", async () => {
    expect(await keyMaterial("k1", fetchSecret)).toBe(PEM);
    expect(await keyMaterial("k2", fetchSecret, () => CERT)).toBeUndefined();
  });

  it("reaches both the host's key and an identity's key", async () => {
    const host = await resolveCredentials({ id: "c1", username: "u", key_id: "k1" }, async () => undefined, fetchSecret, certificateOf);
    expect(host.privateKey).toContain(CERT);
    const identity = await identityCredentials({ id: "i1", username: "u", key_id: "k1" }, fetchSecret, certificateOf);
    expect(identity.privateKey).toContain(CERT);
  });

  it("never hands a database host's TLS client key out as an SSH key", async () => {
    const stored: Record<string, string> = { "password:db1": "pw", "key:db1": "-----BEGIN PRIVATE KEY-----", "passphrase:db1": "pp" };
    const fetch = async (k: string) => stored[k] ?? null;
    const db = await resolveCredentials({ id: "db1", username: "app", connection_type: "database" }, async () => undefined, fetch);
    expect(db).toEqual({ username: "app", password: "pw" });
    const ssh = await resolveCredentials({ id: "db1", username: "app" }, async () => undefined, fetch);
    expect(ssh.privateKey).toBe("-----BEGIN PRIVATE KEY-----");
  });

  it("recognises certificate text", () => {
    expect(isCertificateText(CERT)).toBe(true);
    expect(isCertificateText("ssh-ed25519 AAAAC3 me@host")).toBe(false);
  });
});

describe("certificateStatus", () => {
  const info = (over: Partial<CertificateInfo> = {}): CertificateInfo => ({
    key_id: "deploy@ca", principals: ["deploy"], valid_after: null, valid_before: 2_000, matches_key: true, ...over,
  });

  it("reads unreadable and foreign certificates as errors first", () => {
    expect(certificateStatus(null, 0)).toEqual({ tone: "error", key: "unreadable" });
    expect(certificateStatus(info({ matches_key: false, valid_before: 1 }), 5)).toEqual({ tone: "error", key: "otherKey" });
  });

  it("names the validity window against now", () => {
    expect(certificateStatus(info(), 2_000)).toMatchObject({ tone: "error", key: "expired", at: 2_000 });
    expect(certificateStatus(info({ valid_after: 1_500 }), 1_000)).toMatchObject({ tone: "dim", key: "notYetValid", at: 1_500 });
    expect(certificateStatus(info(), 1_000)).toMatchObject({ tone: "dim", key: "validUntil", at: 2_000, principals: ["deploy"] });
    expect(certificateStatus(info({ valid_before: null, matches_key: null }), 1_000)).toEqual({ tone: "dim", key: "validForever", principals: ["deploy"] });
  });
});
