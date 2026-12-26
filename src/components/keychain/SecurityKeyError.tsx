import { useTranslation } from "react-i18next";
import { FieldError } from "@/components/shared/fieldValidation";
import { isSecurityKeyFile, SECURITY_KEY_ERROR } from "./keyDetection";

/** Shown under a private key field that holds a file only its hardware key could sign with. */
export function SecurityKeyError({ privateKey }: { privateKey: string }) {
  const { t } = useTranslation();
  return <FieldError show={isSecurityKeyFile(privateKey)}>{t(SECURITY_KEY_ERROR)}</FieldError>;
}
