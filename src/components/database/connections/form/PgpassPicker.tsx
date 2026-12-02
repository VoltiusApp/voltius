import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ParsedConnection } from "@/lib/database/connectionUrl";
import { Modal, ModalCard } from "@/components/shared/Modal";

const show = (value: string) => value || "*";

/** Lets the user choose one entry of a .pgpass file to prefill the form. */
export function PgpassPicker({
  entries,
  onChoose,
  onCancel,
}: {
  entries: ParsedConnection[];
  onChoose: (entry: ParsedConnection) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  return (
    <Modal onClose={onCancel} onEnter={() => onChoose(entries[index])}>
      <ModalCard className="p-5 flex flex-col gap-3 w-[28rem] max-w-[calc(100vw-2rem)]">
        <div>
          <h2 className="text-sm font-semibold text-(--t-text-bright)">{t("database.connections.import.pgpassChoose")}</h2>
          <p className="text-xs text-(--t-text-dim)">
            {t("database.connections.import.pgpassCount", { count: entries.length })}
          </p>
        </div>
        <div
          role="radiogroup"
          aria-label={t("database.connections.import.pgpassChoose")}
          className="max-h-72 overflow-y-auto flex flex-col gap-1 rounded-lg border border-(--t-border) p-1"
        >
          {entries.map((entry, i) => (
            <label
              key={i}
              className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-md cursor-pointer text-[13px] hover:bg-(--t-bg-card-hover) has-checked:bg-(--t-bg-elevated)"
            >
              <input
                type="radio"
                name="pgpass-entry"
                checked={index === i}
                onChange={() => setIndex(i)}
                className="accent-(--t-accent)"
              />
              <span className="font-mono text-xs truncate text-(--t-text-primary)">
                {show(entry.user)}@{show(entry.host)}:{entry.port || "*"}/{show(entry.database)}
              </span>
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="btn btn-secondary px-3 py-1.5 rounded-lg text-xs">
            {t("database.shared.cancel")}
          </button>
          <button
            type="button"
            onClick={() => onChoose(entries[index])}
            className="btn btn-primary px-3 py-1.5 rounded-lg text-xs"
          >
            {t("database.connections.import.pgpassUse")}
          </button>
        </div>
      </ModalCard>
    </Modal>
  );
}
