// "Save as saved query" dialog: name, optional folder, connection binding.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { Checkbox } from "@/components/shared/Checkbox";
import { formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";

export interface SaveQueryInput {
  name: string;
  folder: string;
  thisConnectionOnly: boolean;
}

interface Props {
  initial: SaveQueryInput;
  /** False for connections not saved in a vault: the query lives in memory only. */
  persistent: boolean;
  canBind: boolean;
  onSave: (input: SaveQueryInput) => void;
  onCancel: () => void;
}

export function SaveQueryModal({ initial, persistent, canBind, onSave, onCancel }: Props) {
  const { t } = useTranslation();
  const [input, setInput] = useState(initial);
  const valid = input.name.trim() !== "";
  const submit = () => {
    if (valid) onSave({ ...input, name: input.name.trim(), folder: input.folder.trim() });
  };
  return (
    <Modal onClose={onCancel} onEnter={submit}>
      <ModalCard className="p-5 flex flex-col gap-4 w-[26rem] max-w-[calc(100vw-2rem)]">
        <h2 className="text-sm font-semibold text-(--t-text-bright)">{t("database.query.saveQuery.title")}</h2>
        <div>
          <label htmlFor="saved-query-name" className={formLabelClass} style={formLabelStyle}>
            {t("database.query.saveQuery.name")}
          </label>
          <input
            id="saved-query-name"
            autoFocus
            className={formInputClass}
            style={formInputStyle}
            value={input.name}
            maxLength={200}
            onChange={(e) => setInput({ ...input, name: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="saved-query-folder" className={formLabelClass} style={formLabelStyle}>
            {t("database.query.saveQuery.folder")}
          </label>
          <input
            id="saved-query-folder"
            className={formInputClass}
            style={formInputStyle}
            value={input.folder}
            maxLength={200}
            onChange={(e) => setInput({ ...input, folder: e.target.value })}
          />
        </div>
        {canBind && (
          <Checkbox
            checked={input.thisConnectionOnly}
            onChange={(thisConnectionOnly) => setInput({ ...input, thisConnectionOnly })}
            label={t("database.query.saveQuery.thisConnection")}
          />
        )}
        {!persistent && <p className="text-xs text-(--t-status-warning)">{t("database.query.saveQuery.memoryOnly")}</p>}
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onCancel} className="btn btn-secondary px-4 py-2 rounded-lg text-sm font-medium">
            {t("common.action.cancel")}
          </button>
          <button
            type="button"
            disabled={!valid}
            onClick={submit}
            className="btn btn-primary px-4 py-2 rounded-lg text-sm font-medium"
          >
            {t("database.shared.save")}
          </button>
        </div>
      </ModalCard>
    </Modal>
  );
}
