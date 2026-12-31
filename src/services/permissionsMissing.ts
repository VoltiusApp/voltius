import i18n from "@/i18n";

export const permissionsMissingError = (missing: readonly string[]): Error =>
  new Error(i18n.t("common.clipboard.permissionsMissing", {
    permissions: missing.map((p) => i18n.t(`members.permission.${p}`)).join(", "),
  }));
