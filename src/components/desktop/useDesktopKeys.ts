import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { getDesktop, subscribeDesktops, type DesktopInput } from "@/services/remoteDesktop";
import type { Modifier } from "@/stores/modifierLatchCore";
import { takeLatchMods } from "@/stores/modifierLatchStore";
import { sendFromKeys, type KeysTarget } from "@/components/mobile/mobileKeys";
import { DESKTOP_DRAWER_TABS, DESKTOP_EXTRA_KEYS, WIN_KEY } from "@/components/mobile/extraKeysCore";
import { keyChord, specialKeyInputs } from "./input";

const MODS: readonly Modifier[] = ["ctrl", "alt", "shift"];
const LEAD = [WIN_KEY];

export function useDesktopKeys(sessionId: string): KeysTarget {
  const { t } = useTranslation();
  const status = useSyncExternalStore(subscribeDesktops, () => {
    const desk = getDesktop(sessionId);
    if (!desk?.state.info) return "closed";
    return desk.state.viewOnly ? "viewOnly" : "open";
  });
  const sendInputs = (inputs: () => DesktopInput[]) => {
    const desk = getDesktop(sessionId);
    if (desk?.state.info) sendFromKeys(desk.state.viewOnly ? t("desktop.viewOnlyKeys") : null, () => desk.input(inputs()));
  };
  return {
    blocked: status !== "open", mods: MODS, lead: LEAD, row: DESKTOP_EXTRA_KEYS, tabs: DESKTOP_DRAWER_TABS,
    press: (key) => sendInputs(() => specialKeyInputs(key, takeLatchMods())),
    send: (k) => {
      if (k.kind === "combo") sendInputs(() => keyChord(k.keys));
    },
  };
}
