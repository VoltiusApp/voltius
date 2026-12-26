import { usePersonalSecretField } from "@/hooks/usePersonalSecretField";
import { decodeSudoPassword, editedSudoPassword } from "@/services/sudoPassword";

const SUDO_CODEC = {
  decode: (stored: string | null | undefined) => {
    const sudo = decodeSudoPassword(stored);
    return sudo && { secret: sudo.password, flag: sudo.useLogin };
  },
  edited: editedSudoPassword,
};

export function useSudoPasswordField(vaultId: string) {
  const field = usePersonalSecretField(vaultId, SUDO_CODEC);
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
