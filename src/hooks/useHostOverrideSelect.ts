import { useTranslation } from "react-i18next";
import { useRangeSelect } from "@/components/shared/ManagedNote";
import { DETECTED_PORTS_POLICY_KEY } from "@/stores/connectivitySettingsStore";
import { usePolicyLock } from "@/stores/policyStore";
import { DETECTED_PORTS_LABEL_KEYS, DETECTED_PORTS_MODES } from "@/utils/detectedPorts";
import { KEEPALIVE_PRESETS, type KeepalivePreset } from "@/utils/keepalive";

const PRESETS = Object.keys(KEEPALIVE_PRESETS) as KeepalivePreset[];

/** Options for a host's own value of a global enum setting, within what the policy allows. */
function useHostOverrideSelect<V extends string>(key: string, values: readonly V[], labelKey: (v: V) => string) {
  const { t } = useTranslation();
  const label = (v: V) => t(labelKey(v));
  const select = useRangeSelect(key, values, label);
  const locked = usePolicyLock(key).locked;
  const hostValue = (v: V | "") => (locked || (v && !select.allows(v)) ? "" : v);
  /** The select's options, led by the one that follows the global value. */
  const withInherit = (global: V) => [
    { value: "", label: t("connections.form.inheritKeepalive", { label: label(global) }) },
    ...select.options,
  ];
  return { note: select.note, locked, hostValue, withInherit };
}

export const useKeepaliveSelect = () =>
  useHostOverrideSelect("appSettings.keepalivePreset", PRESETS, (p) => KEEPALIVE_PRESETS[p].labelKey);

export const useDetectedPortsSelect = () =>
  useHostOverrideSelect(DETECTED_PORTS_POLICY_KEY, DETECTED_PORTS_MODES, (m) => DETECTED_PORTS_LABEL_KEYS[m]);
