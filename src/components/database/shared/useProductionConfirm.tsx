import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Connection } from "@/types";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { isProduction } from "@/lib/database/engines";
import { connectionDisplayName } from "@/utils/connectionDisplayName";

/** The host's name and environment, as a confirmation names them. */
export const hostLabels = (t: TFunction, connection: Connection) => {
  const environment = connection.database?.environment;
  return { name: connectionDisplayName(connection), environment: environment && t(`database.form.environment.${environment}`) };
};

export const hostLine = (t: TFunction, connection: Connection) => {
  const { name, environment } = hostLabels(t, connection);
  return t("database.tools.onHost", { name: environment ? `${name} (${environment})` : name });
};

/** On a production host `key` names the host; `extra` follows it on every host. */
export const confirmMessage = (t: TFunction, connection: Connection, key: string, values: Record<string, unknown>, extra?: string | false) =>
  [isProduction(connection) && t(key, { ...values, ...hostLabels(t, connection) }), extra].filter(Boolean).join(" ");

export interface ConfirmOptions {
  confirmLabel?: string;
  productionTitle?: string;
  /** Asks on every host, under this title unless the host is production. */
  ask?: string;
}

export function useProductionConfirm(
  connection: Connection | undefined, run: () => void, message: string, { confirmLabel, productionTitle, ask }: ConfirmOptions = {},
): { request: () => void; dialog: ReactNode } {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const production = isProduction(connection);
  const confirm = () => {
    setOpen(false);
    run();
  };
  return {
    request: () => (production || ask !== undefined ? setOpen(true) : run()),
    dialog: open && (
      <ConfirmModal
        tone={ask !== undefined ? "danger" : "warning"}
        icon={production ? "lucide:shield-alert" : undefined}
        title={production ? productionTitle ?? t("database.workspace.edit.productionTitle") : ask ?? ""}
        message={message}
        confirmLabel={confirmLabel ?? t("database.workspace.edit.apply")}
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
      />
    ),
  };
}
