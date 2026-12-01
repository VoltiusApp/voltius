import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));

import { eidOf, isSshCandidate, toBundle } from "./mapping";
import type { PmItem, PmSecret } from "./api";
import { decodeStoredTotp, usableTotp } from "@/services/totpSecret";

const item = (over: Partial<PmItem>): PmItem => ({
  id: "x",
  title: "Entry",
  kind: "login",
  vault: null,
  updated: null,
  host: null,
  port: null,
  username: null,
  ...over,
});

const secret = (over: Partial<PmSecret>): PmSecret => ({
  username: null,
  password: null,
  privateKey: null,
  publicKey: null,
  totp: null,
  host: null,
  port: null,
  ...over,
});

describe("isSshCandidate", () => {
  it("offers keys, servers and logins with a host; a website login only on request", () => {
    expect(isSshCandidate(item({ kind: "sshKey" }))).toBe(true);
    expect(isSshCandidate(item({ kind: "server" }))).toBe(true);
    expect(isSshCandidate(item({ kind: "login", host: "db01" }))).toBe(true);
    expect(isSshCandidate(item({ kind: "login" }))).toBe(false);
  });
});

describe("toBundle", () => {
  it("an ssh key becomes a key", () => {
    const b = toBundle([{ manager: "bitwarden", item: item({ id: "k1", kind: "sshKey", title: "Deploy" }), secret: secret({ privateKey: "PRIV", publicKey: "ssh-ed25519 AAAA" }) }], true);
    expect(b.keys).toEqual([expect.objectContaining({ _eid: eidOf("bitwarden", "k1", "key"), name: "Deploy", private_key: "PRIV", public_key: "ssh-ed25519 AAAA" })]);
    expect(b.connections).toEqual([]);
  });

  it("a login with an ssh address becomes a host with its credentials", () => {
    const b = toBundle(
      [{ manager: "onepassword", item: item({ id: "l1", title: "db01" }), secret: secret({ host: "db01.example.com", port: 2222, username: "admin", password: "pw" }) }],
      true,
    );
    expect(b.connections).toEqual([
      expect.objectContaining({ _eid: eidOf("onepassword", "l1", "connection"), name: "db01", host: "db01.example.com", port: 2222, username: "admin", password: "pw", auth_type: "password" }),
    ]);
    expect(b.identities).toEqual([]);
  });

  it("a website login becomes an identity", () => {
    const b = toBundle([{ manager: "bitwarden", item: item({ id: "w1", title: "Shop" }), secret: secret({ username: "me", password: "pw" }) }], true);
    expect(b.identities).toEqual([expect.objectContaining({ _eid: eidOf("bitwarden", "w1", "identity"), name: "Shop", username: "me", password: "pw" })]);
    expect(b.connections).toEqual([]);
  });

  it("a TOTP secret goes along only into a personal vault, with autofill off", () => {
    const entry = { manager: "bitwarden" as const, item: item({ id: "l1" }), secret: secret({ host: "db", username: "u", totp: "JBSWY3DPEHPK3PXP" }) };
    expect(decodeStoredTotp(toBundle([entry], true).connections[0].totp)).toEqual({ secret: "JBSWY3DPEHPK3PXP", autofill: false });
    expect(toBundle([entry], false).connections[0].totp).toBeUndefined();
  });

  it("a TOTP value Voltius can't compute codes from is left out", () => {
    for (const totp of ["steam://ABCDEF", "otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1", "not base32!"]) {
      const entry = { manager: "bitwarden" as const, item: item({ id: "l1" }), secret: secret({ host: "db", totp }) };
      expect(toBundle([entry], true).connections[0].totp).toBeUndefined();
      expect(usableTotp(totp)).toBeNull();
    }
    expect(usableTotp("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP")).not.toBeNull();
  });

  it("an ssh key carries its type", () => {
    const pub = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl x";
    const b = toBundle([{ manager: "bitwarden", item: item({ id: "k1", kind: "sshKey" }), secret: secret({ privateKey: "-----BEGIN RSA PRIVATE KEY-----\nX\n-----END RSA PRIVATE KEY-----", publicKey: pub }) }], true);
    expect(b.keys[0].key_type).toBe("RSA");
  });
});
