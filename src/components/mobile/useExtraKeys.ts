import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { DEFAULT_EXTRA_KEYS, PALETTE, sameExtraKeys, type KeyId } from "./extraKeysCore";

export function extraKeyName(id: KeyId, t: TFunction): string {
  const p = PALETTE[id];
  if (p.kind === "passwords") return t("terminal.passwordPicker.title");
  if (p.kind === "chord") return `${p.label} ${t(`mobile.keysDrawer.captions.${p.caption}`)}`;
  return p.key === "ShiftTab" ? p.label : p.key;
}

export function useExtraKeyName(): (id: KeyId) => string {
  const { t } = useTranslation();
  return (id) => extraKeyName(id, t);
}

export function useExtraKeysLayout() {
  const layout = useTerminalSettingsStore((s) => s.extraKeys);
  const setLayout = useTerminalSettingsStore((s) => s.setExtraKeys);
  return { layout, setLayout, atDefault: sameExtraKeys(layout, DEFAULT_EXTRA_KEYS), reset: () => setLayout([...DEFAULT_EXTRA_KEYS]) };
}
