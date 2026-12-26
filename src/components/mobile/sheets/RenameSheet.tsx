import { useState } from "react";
import { useTranslation } from "react-i18next";
import BottomSheet from "./BottomSheet";

/** A name field and its confirm button; `onSubmit` gets the trimmed name, only when it changed. */
export default function RenameSheet({ title, initial, attr, onSubmit, onClose }: {
  title: string;
  initial: string;
  attr: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  return (
    <BottomSheet title={title} onClose={onClose}>
      <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} {...{ [`data-${attr}-input`]: "" }}
        className="w-full rounded-xl px-3 h-11 text-sm outline-none text-(--t-text-primary) mb-2"
        style={{ background: "var(--t-bg-card)", border: "1px solid var(--t-border)" }} />
      <button {...{ [`data-${attr}-go`]: "" }} className="w-full px-3 py-3 rounded-xl text-sm font-medium" style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
        onClick={() => { const v = value.trim(); onClose(); if (v && v !== initial) onSubmit(v); }}>{t("common.action.rename")}</button>
    </BottomSheet>
  );
}
