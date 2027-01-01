import { usePersonalSecretField } from "@/hooks/usePersonalSecretField";
import type { SecretEdits } from "@/hooks/useSecretEdits";
import { decodeStoredTotp, editedTotp } from "@/services/totpSecret";

const TOTP_CODEC = {
  decode: (stored: string | null | undefined) => {
    const totp = decodeStoredTotp(stored);
    return totp && { secret: totp.secret, flag: totp.autofill };
  },
  edited: editedTotp,
};

/** A host's or identity's TOTP field: state, loading from the store, and what a save writes. */
export function useTotpField<K extends string>(vaultId: string, edits: SecretEdits<K | "totp">) {
  const field = usePersonalSecretField(vaultId, TOTP_CODEC, edits, "totp");
  return {
    secret: field.secret,
    autofill: field.flag,
    load: field.load,
    edited: field.edited,
    fieldProps: (markDirty: () => void) => {
      const { onSecret, onFlag } = field.handlers(markDirty);
      return { secret: field.secret, autofill: field.flag, teamVault: field.teamVault, onSecret, onAutofill: onFlag };
    },
  };
}
