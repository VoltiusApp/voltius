import { describe, expect, it } from "vitest";
import { detectKeyInfo, isSecurityKeyFile } from "./keyDetection";
import { opensshKeyFile } from "./__fixtures__/opensshKeyFile";

const fixtures = import.meta.glob("/src-tauri/src/commands/fixtures/*.ppk", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const fixture = (name: string) => fixtures[`/src-tauri/src/commands/fixtures/${name}`];

describe("detectKeyInfo", () => {
  it.each(["sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com"])("refuses a security key file (%s), whatever the public half says", (type) => {
    const refused = { type, valid: false, errorKey: "errors.ssh-security-key-unsupported" };
    expect(detectKeyInfo(opensshKeyFile(type), "")).toEqual(refused);
    expect(detectKeyInfo(opensshKeyFile(type), "ssh-ed25519 AAAA")).toEqual(refused);
    expect(isSecurityKeyFile(opensshKeyFile(type))).toBe(true);
  });

  it("still names the type of an ordinary OpenSSH key", () => {
    expect(detectKeyInfo(opensshKeyFile("ssh-ed25519"), "")).toEqual({ type: "ED25519", valid: true });
    expect(isSecurityKeyFile(opensshKeyFile("ssh-ed25519"))).toBe(false);
  });

  it("recognises PuTTY keys and their algorithm", () => {
    expect(detectKeyInfo(fixture("ed25519.ppk"), "")).toEqual({ type: "ED25519", valid: true });
    expect(detectKeyInfo(fixture("rsa-encrypted.ppk"), "")).toEqual({ type: "RSA", valid: true });
    expect(detectKeyInfo(fixture("ecdsa-v2.ppk"), "")).toEqual({ type: "ECDSA P-256", valid: true });
  });

  it("flags a PuTTY key cut off before its MAC line", () => {
    const truncated = fixture("ed25519.ppk").split("Private-MAC:")[0];
    expect(detectKeyInfo(truncated, "")).toEqual({ type: null, valid: false, errorKey: "keychain.keyForm.incompleteKey" });
  });
});
