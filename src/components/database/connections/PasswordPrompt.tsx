import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { formInputStyle } from "@/components/shared/Panel";
import type { SavedConnection } from "@/lib/database/profiles";
import { EngineLogo } from "./badges";
import { inputClass } from "./form/fields";

/** Asks for the password of a saved profile that has none stored. */
export function PasswordPrompt({
  row,
  readOnly,
  onSubmit,
  onCancel,
  onEdit,
}: {
  row: SavedConnection;
  readOnly: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const p = row.profile;
  return (
    <Modal onClose={onCancel}>
      <ModalCard className="p-5 flex flex-col gap-3 w-[24rem] max-w-[calc(100vw-2rem)]">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(password);
          }}
        >
          <div className="flex items-center gap-3">
            <EngineLogo engine={p.engine} size={30} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate text-(--t-text-bright)">
                {t("database.connections.passwordPrompt.title", { name: row.name })}
              </h2>
              <p className="text-xs truncate text-(--t-text-dim)">{`${p.user}@${p.host}:${p.port}/${p.database}`}</p>
            </div>
          </div>
          <label className="block">
            <span className="block text-[11px] font-semibold mb-1 text-(--t-text-dim)">
              {t("database.connections.credentials.password")}
            </span>
            <input
              type="password"
              autoFocus
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
              style={formInputStyle}
            />
          </label>
          <p className="text-xs text-(--t-text-dim)">{t("database.connections.passwordPrompt.hint")}</p>
          {readOnly && (
            <p className="flex items-center gap-1.5 text-xs text-(--t-status-warning)">
              <Icon icon="lucide:lock" width={12} />
              {t("database.connections.passwordPrompt.readOnly")}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onEdit} className="text-xs text-(--t-text-secondary) hover:text-(--t-accent) underline-offset-2 hover:underline">
              {t("database.connections.passwordPrompt.edit")}
            </button>
            <span className="flex-1" />
            <button type="button" onClick={onCancel} className="btn btn-secondary px-3 py-1.5 rounded-lg text-xs">
              {t("database.shared.cancel")}
            </button>
            <button type="submit" className="btn btn-primary px-3 py-1.5 rounded-lg text-xs">
              {t("database.connections.form.connect")}
            </button>
          </div>
        </form>
      </ModalCard>
    </Modal>
  );
}
