import { useRef, useState } from "react";
import { resolveTeamIdForVaultId } from "@/services/teamVaultSecrets";

export interface PersonalSecretCodec {
  decode: (stored: string | null | undefined) => { secret: string; flag: boolean } | null;
  /** null leaves the stored value alone, "" removes it. */
  edited: (dirty: boolean, teamVault: boolean, secret: string, flag: boolean) => string | null;
}

/** A host or identity secret that stays personal: a value plus one switch, loaded from the store and saved through `codec`. */
export function usePersonalSecretField(vaultId: string, codec: PersonalSecretCodec) {
  const [secret, setSecret] = useState("");
  const [flag, setFlag] = useState(false);
  const dirty = useRef(false);
  const teamVault = resolveTeamIdForVaultId(vaultId) !== null;

  const edit = <T,>(set: (v: T) => void, markDirty: () => void) => (v: T) => {
    markDirty();
    dirty.current = true;
    set(v);
  };

  return {
    secret,
    flag,
    teamVault,
    load: (stored: string | null | undefined) => {
      const decoded = stored === "" ? { secret: "", flag: false } : codec.decode(stored);
      if (!decoded || dirty.current) return;
      setSecret(decoded.secret);
      setFlag(decoded.flag);
    },
    edited: () => codec.edited(dirty.current, teamVault, secret, flag),
    handlers: (markDirty: () => void) => ({ onSecret: edit(setSecret, markDirty), onFlag: edit(setFlag, markDirty) }),
  };
}
