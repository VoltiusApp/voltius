import { useRef, useState } from "react";
import { resolveTeamIdForVaultId } from "@/services/teamVaultSecrets";
import { decodeStoredTotp, editedTotp } from "@/services/totpSecret";

/** A host's or identity's TOTP field: state, loading from the store, and what a save writes. */
export function useTotpField(vaultId: string) {
  const [secret, setSecret] = useState("");
  const [autofill, setAutofill] = useState(false);
  const dirty = useRef(false);
  const teamVault = resolveTeamIdForVaultId(vaultId) !== null;

  const edit = <T,>(set: (v: T) => void, markDirty: () => void) => (v: T) => {
    markDirty();
    dirty.current = true;
    set(v);
  };

  return {
    secret,
    autofill,
    load: (stored: string | null | undefined) => {
      const totp = decodeStoredTotp(stored);
      if (!totp || dirty.current) return;
      setSecret(totp.secret);
      setAutofill(totp.autofill);
    },
    /** null leaves the stored value alone, "" removes it. */
    edited: () => editedTotp(dirty.current, teamVault, secret, autofill),
    fieldProps: (markDirty: () => void) => ({
      secret,
      autofill,
      teamVault,
      onSecret: edit(setSecret, markDirty),
      onAutofill: edit(setAutofill, markDirty),
    }),
  };
}
