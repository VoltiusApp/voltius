// Prompt for `:name` parameters before a run. Values are remembered per tab.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { FormSelect } from "@/components/shared/FormSelect";
import { formInputClass, formInputStyle } from "@/components/shared/Panel";
import { coerceParameter, type ParameterType, type ParameterValue } from "./runPlan";

interface Props {
  names: string[];
  initial: Record<string, ParameterValue>;
  onSubmit: (values: Record<string, ParameterValue>) => void;
  onCancel: () => void;
}

const TYPES: ParameterType[] = ["auto", "text", "number", "null"];

export function ParametersModal({ names, initial, onSubmit, onCancel }: Props) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, ParameterValue>>(() =>
    Object.fromEntries(names.map((name) => [name, initial[name] ?? { value: "", type: "auto" }])),
  );
  const [error, setError] = useState("");
  const typeOptions = TYPES.map((type) => ({ value: type, label: t("database.query.params.types." + type) }));

  const update = (name: string, patch: Partial<ParameterValue>) =>
    setValues((prev) => ({ ...prev, [name]: { ...prev[name], ...patch } }));

  function submit() {
    try {
      for (const name of names) coerceParameter(values[name]);
      onSubmit(values);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <Modal onClose={onCancel} onEnter={submit}>
      <ModalCard className="p-5 flex flex-col gap-4 w-[30rem] max-w-[calc(100vw-2rem)]">
        <div>
          <h2 className="text-sm font-semibold text-(--t-text-bright)">{t("database.query.params.title")}</h2>
          <p className="text-xs text-(--t-text-dim)">{t("database.query.params.subtitle")}</p>
        </div>
        <div className="flex flex-col gap-2 max-h-[50vh] overflow-y-auto">
          {names.map((name, i) => {
            const value = values[name];
            return (
              <div key={name} className="grid grid-cols-[8rem_1fr_7rem] items-center gap-2">
                <label htmlFor={"param-" + name} className="truncate font-mono text-xs text-(--t-text-secondary)" title={":" + name}>
                  :{name}
                </label>
                <input
                  id={"param-" + name}
                  autoFocus={i === 0}
                  className={formInputClass + " h-8 py-1 font-mono text-xs"}
                  style={formInputStyle}
                  value={value.type === "null" ? "" : value.value}
                  disabled={value.type === "null"}
                  placeholder={value.type === "null" ? "NULL" : t("database.query.params.placeholder")}
                  onChange={(e) => update(name, { value: e.target.value })}
                />
                <FormSelect
                  value={value.type}
                  options={typeOptions}
                  ariaLabel={t("database.query.params.typeOf", { name })}
                  onChange={(type) => update(name, { type: type as ParameterType })}
                />
              </div>
            );
          })}
        </div>
        {error && <p role="alert" className="text-xs text-(--t-status-error)">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onCancel} className="btn btn-secondary px-4 py-2 rounded-lg text-sm font-medium">
            {t("common.action.cancel")}
          </button>
          <button type="button" onClick={submit} className="btn btn-primary px-4 py-2 rounded-lg text-sm font-medium">
            {t("database.query.params.run")}
          </button>
        </div>
      </ModalCard>
    </Modal>
  );
}
