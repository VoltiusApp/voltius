import { useState } from "react";
import type { SecretEdits } from "@/hooks/useSecretEdits";
import { resolveTeamIdForVaultId } from "@/services/teamVaultSecrets";

export interface PersonalSecretCodec {
  decode: (stored: string | null | undefined) => { secret: string; flag: boolean } | null;
  /** null leaves the stored value alone, "" removes it. */
  edited: (dirty: boolean, teamVault: boolean, secret: string, flag: boolean) => string | null;
}

/** A host or identity secret that stays personal: a value plus one switch, loaded from the store and saved through `codec`.
 *  `edits` tracks it under `key`, together with the form's other secrets. */
export function usePersonalSecretField<K extends string>(vaultId: string, codec: PersonalSecretCodec, edits: SecretEdits<K>, key: K) {
  const [secret, setSecret] = useState("");
  const [flag, setFlag] = useState(false);
  const teamVault = resolveTeamIdForVaultId(vaultId) !== null;

  const edit = <T,>(set: (v: T) => void, markDirty: () => void) => (v: T) => {
    markDirty();
    edits.mark(key);
    set(v);
  };

  return {
    secret,
    flag,
    teamVault,
    load: (stored: string | null | undefined) => {
      const decoded = stored === "" ? { secret: "", flag: false } : codec.decode(stored);
      if (!decoded || edits.edited(key)) return;
      // Already what the field stands for, which may hold a space the codec drops.
      if (codec.edited(true, false, secret, flag) === stored) return;
      setSecret(decoded.secret);
      setFlag(decoded.flag);
    },
    edited: () => codec.edited(edits.edited(key), teamVault, secret, flag),
    handlers: (markDirty: () => void) => ({ onSecret: edit(setSecret, markDirty), onFlag: edit(setFlag, markDirty) }),
  };
}
