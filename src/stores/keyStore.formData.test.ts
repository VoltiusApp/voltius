import { describe, expect, it } from "vitest";

import { keyToFormData } from "@/services/keyFormData";
import type { SshKey } from "@/types";

describe("keyToFormData", () => {
  // key_update replaces the whole form: a field left out here is erased by every
  // rename, pin and undo, and the erasure syncs.
  it("carries every field a key's form has, the certificate included", () => {
    const key: SshKey = {
      id: "k1", name: "deploy", key_type: "ed25519", certificate: "ssh-ed25519-cert-v01@openssh.com AAAA ca",
      tags: ["a"], folder_id: "f1", vault_id: "personal", pinned: true,
      created_at: "t", updated_at: "t", clocks: {},
    };
    expect(keyToFormData(key)).toEqual({
      name: "deploy", key_type: "ed25519", certificate: "ssh-ed25519-cert-v01@openssh.com AAAA ca",
      tags: ["a"], folder_id: "f1", vault_id: "personal", pinned: true,
    });
  });
});
