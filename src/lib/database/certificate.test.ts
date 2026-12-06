import { describe, expect, it } from "vitest";
import { certificateCommonName, isPemCertificate, isPemPrivateKey } from "./certificate";

const CA = `-----BEGIN CERTIFICATE-----
MIIBuDCCAV2gAwIBAgIUEyLFSjz9wUKNIrFY3mkFNIa5a8cwCgYIKoZIzj0EAwIw
MTEVMBMGA1UECgwMVm9sdGl1cyBUZXN0MRgwFgYDVQQDDA9Wb2x0aXVzIFRlc3Qg
Q0EwHhcNMjYxMjAyMTEwOTE0WhcNMzYxMTI5MTEwOTE0WjAxMRUwEwYDVQQKDAxW
b2x0aXVzIFRlc3QxGDAWBgNVBAMMD1ZvbHRpdXMgVGVzdCBDQTBZMBMGByqGSM49
AgEGCCqGSM49AwEHA0IABJmMZ9Xj/uJTWSLUtUsqGuTLYAMiroiytW0ql1INVXoq
Oks9dLlxvuTNPQzvJQ/4oB+a2dDm6nGr2agBM6F/B1yjUzBRMB0GA1UdDgQWBBS3
aw5CzMupgR6JxAWT/WpI2bGWezAfBgNVHSMEGDAWgBS3aw5CzMupgR6JxAWT/WpI
2bGWezAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0kAMEYCIQCCrA9dknMM
H6d02dhcgX16REwoCMRhKOH9/tbgPHdr5wIhAPf8P/VWX4mhZj0RRKhM7xhqGFcl
vB0U6sqVC5D2aMFY
-----END CERTIFICATE-----`;

const LEAF_V1 = `-----BEGIN CERTIFICATE-----
MIIBUzCB+gIUbodVda6bz+ecSaCPVFmHQ2BnjrYwCgYIKoZIzj0EAwIwMTEVMBMG
A1UECgwMVm9sdGl1cyBUZXN0MRgwFgYDVQQDDA9Wb2x0aXVzIFRlc3QgQ0EwHhcN
MjYxMjAyMTEwOTE4WhcNMzYxMTI5MTEwOTE4WjAoMRAwDgYDVQQKDAdWb2x0aXVz
MRQwEgYDVQQDDAtkYi5pbnRlcm5hbDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IA
BAoWyxAmpU2i2edzsmTOe1VikpYGsRhuvFZ9dUcfA8jFgr/g+LwCkmwOEavkc8et
DgzrbLoBp4j+r2K+vMJ3BtkwCgYIKoZIzj0EAwIDSAAwRQIhAIsqip7lasG2e+Gf
j2q88e59LGhDKe+FHq3eSYD6NO3RAiBx/Ce4L14L2cP0psrvdoUaA6j5cL7OxlpW
YoPFDt8GZQ==
-----END CERTIFICATE-----`;

const NO_CN = `-----BEGIN CERTIFICATE-----
MIIBgDCCASagAwIBAgITFhT2sC43FJ0dQ4Y+jIJeqLfINjAKBggqhkjOPQQDAjAW
MRQwEgYDVQQKDAtObyBOYW1lIE9yZzAeFw0yNjEyMDIxMTA5MTRaFw0zNjExMjkx
MTA5MTRaMBYxFDASBgNVBAoMC05vIE5hbWUgT3JnMFkwEwYHKoZIzj0CAQYIKoZI
zj0DAQcDQgAEgYJco1VtSW0oSPwu1WPubxkqL4Qa2TGwGhsIfnA27oh2hb7hPsMZ
ElelpWvzeESkUCU10vH2aT0yM1WAwt8voaNTMFEwHQYDVR0OBBYEFPmdUx8OC0UH
44uv71u30JiMkUq4MB8GA1UdIwQYMBaAFPmdUx8OC0UH44uv71u30JiMkUq4MA8G
A1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIhAJT+ZpANzSKw9WS1c9hF
K0/tx36LZOyvLTzzFeaYigJXAiASPgoKyYyjq6qE3GyWR4sal1JCrpI54Of4K1t0
/QeDUQ==
-----END CERTIFICATE-----`;

describe("isPemCertificate", () => {
  it("accepts a PEM certificate after leading blanks and refuses anything else", () => {
    expect(isPemCertificate(`\n  ${CA}`)).toBe(true);
    expect(isPemCertificate("-----BEGIN PUBLIC KEY-----\nAAAA")).toBe(false);
    expect(isPemCertificate("MIIBuDCC")).toBe(false);
  });
});

describe("isPemPrivateKey", () => {
  it("accepts the unencrypted key formats rustls reads", () => {
    expect(isPemPrivateKey("\n-----BEGIN PRIVATE KEY-----\nMIGH\n-----END PRIVATE KEY-----")).toBe(true);
    expect(isPemPrivateKey("-----BEGIN RSA PRIVATE KEY-----\nMIIE")).toBe(true);
    expect(isPemPrivateKey("-----BEGIN EC PRIVATE KEY-----\nMHcC")).toBe(true);
  });

  it("refuses encrypted, OpenSSH and non-key PEM", () => {
    expect(isPemPrivateKey("-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIF")).toBe(false);
    expect(isPemPrivateKey("-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n")).toBe(false);
    expect(isPemPrivateKey("-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl")).toBe(false);
    expect(isPemPrivateKey(CA)).toBe(false);
  });
});

describe("certificateCommonName", () => {
  it("reads the subject CN, not the issuer's", () => {
    expect(certificateCommonName(LEAF_V1)).toBe("db.internal");
    expect(certificateCommonName(CA)).toBe("Voltius Test CA");
    expect(certificateCommonName(`${LEAF_V1}\n${CA}`)).toBe("db.internal");
  });

  it("is null without a CN or a parsable body", () => {
    expect(certificateCommonName(NO_CN)).toBeNull();
    expect(certificateCommonName("-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----")).toBeNull();
    expect(certificateCommonName("not a certificate")).toBeNull();
  });
});
