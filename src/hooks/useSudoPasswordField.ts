import { usePersonalSecretField } from "@/hooks/usePersonalSecretField";
import type { SecretEdits } from "@/hooks/useSecretEdits";
import { decodeSudoPassword, editedSudoPassword } from "@/services/sudoPassword";

const SUDO_CODEC = {
  decode: (stored: string | null | undefined) => {
    const sudo = decodeSudoPassword(stored);
    return sudo && { secret: sudo.password, flag: sudo.useLogin };
  },
  edited: editedSudoPassword,
};

export function useSudoPasswordField<K extends string>(vaultId: string, edits: SecretEdits<K | "sudo_password">) {
  const field = usePersonalSecretField(vaultId, SUDO_CODEC, edits, "sudo_password");
  return {
    password: field.secret,
    useLogin: field.flag,
    load: field.load,
    edited: field.edited,
    fieldProps: (markDirty: () => void) => {
      const { onSecret, onFlag } = field.handlers(markDirty);
      return { password: field.secret, useLogin: field.flag, teamVault: field.teamVault, onPassword: onSecret, onUseLogin: onFlag };
    },
  };
}
