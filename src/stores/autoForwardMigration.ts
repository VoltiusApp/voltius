import { isAdminDefaulted, useAdminDefaultsStore } from "./adminDefaultsStore";
import { useAppSettingsTimestampStore } from "./appSettingsTimestampStore";
import { useConnectivitySettingsStore } from "./connectivitySettingsStore";
import { useSyncPrefsStore } from "./syncPrefsStore";
import { useToggleSettingsStore } from "./toggleSettingsStore";
import { AUTO_FORWARD_TOGGLE, modeFromAutoForward } from "@/utils/detectedPorts";

const TOGGLE_LEAF = `toggles.${AUTO_FORWARD_TOGGLE}`;
const TOGGLE_KEY = `appSettings.${TOGGLE_LEAF}`;

/** Carries a chosen `auto-forward` toggle over to `detectedPorts`; an unset one leaves the default. */
export function migrateAutoForwardToggle(): void {
  const { [AUTO_FORWARD_TOGGLE]: on, ...values } = useToggleSettingsStore.getState().values as Record<string, boolean | undefined>;
  if (typeof on !== "boolean") return;
  useToggleSettingsStore.setState({ values });

  const synced = useSyncPrefsStore.getState().settingSyncOverrides?.[TOGGLE_KEY];
  if (synced !== undefined) useSyncPrefsStore.getState().setSettingSync("appSettings.detectedPorts", synced);

  // The admin's default, not a choice: it is applied again under the new key.
  if (isAdminDefaulted(TOGGLE_KEY)) {
    useAdminDefaultsStore.getState().clear(TOGGLE_KEY);
    return;
  }
  useConnectivitySettingsStore.setState({ detectedPorts: modeFromAutoForward(on) });
  const { clocks, adoptClocks } = useAppSettingsTimestampStore.getState();
  if (clocks[TOGGLE_LEAF]) adoptClocks({ detectedPorts: clocks[TOGGLE_LEAF] });
}
