import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { Pills } from "@/components/shared/Pills";
import { useUIStore, type KeysDrawerTab } from "@/stores/uiStore";
import { DRAWER_KEYS } from "./extraKeysCore";
import { KEY_STYLE, LatchKey, TapKey, keepKeyboardClosed, keyClass, noFocusSteal, useKeysTarget, useTapKey, type KeysTarget } from "./mobileKeys";
import { useTerminalPanelItems } from "./terminalPanelItems";

function PanelChips() {
  const items = useTerminalPanelItems();
  return (
    <div className="h-full grid grid-rows-2 grid-flow-col auto-cols-max gap-0.5 overflow-x-auto scrollbar-none" style={{ touchAction: "pan-x" }}>
      {items.map((it) => (
        <button key={it.key} data-mobile-panel-quick={it.key} onClick={it.onTap}
          className="flex items-center gap-1.5 px-3 rounded-[9px] text-xs font-medium" style={KEY_STYLE}>
          <Icon icon={it.icon} width={15} />{it.label}
        </button>
      ))}
    </div>
  );
}

function EditKeysButton() {
  const { t } = useTranslation();
  const setOpen = useUIStore((s) => s.setExtraKeysEditorOpen);
  const tap = useTapKey(() => setOpen(true));
  return (
    <button data-mobile-keys-edit aria-label={t("mobile.keysDrawer.editKeys")} {...tap}
      className="relative w-[30px] h-[30px] shrink-0 rounded-[9px] flex items-center justify-center" style={KEY_STYLE}>
      <Icon icon="lucide:pencil" width={14} />
    </button>
  );
}

/** Tabbed keys above the extra-keys row: navigation, readline chords, F-keys and the terminal panels. */
export default function MobileKeysDrawer({ keyboardOpen, target }: { keyboardOpen?: boolean; target?: KeysTarget }) {
  const { t } = useTranslation();
  const keys = useKeysTarget(target);
  const stored = useUIStore((s) => s.terminalKeysDrawerTab);
  const setTab = useUIStore((s) => s.setTerminalKeysDrawerTab);
  const tab = keys.tabs.includes(stored) ? stored : keys.tabs[0] ?? "nav";
  const cls = keyClass(keys.blocked);
  const tabKeys = tab === "panels" ? [] : DRAWER_KEYS[tab];
  return (
    <div data-mobile-keys-drawer className="shrink-0 flex flex-col gap-0.5 px-1 pt-1 pb-0.5 border-t"
      style={{ background: "var(--t-bg-chrome)", borderColor: "var(--t-border)" }}
      onMouseDown={noFocusSteal} onTouchStart={() => keepKeyboardClosed(keyboardOpen)}>
      <div className="flex items-center gap-1 px-0.5">
        <div className="flex-1 min-w-0">
          <Pills<KeysDrawerTab> value={tab} onChange={setTab}
            options={keys.tabs.map((value) => ({ value, label: t(`mobile.keysDrawer.tabs.${value}`) }))} />
        </div>
        {!keys.mods.includes("shift") && (
          <LatchKey mod="shift" className="relative w-14 h-[30px] rounded-[9px] text-xs font-semibold flex items-center justify-center gap-1">
            <Icon icon="lucide:arrow-big-up" width={14} />Shift
          </LatchKey>
        )}
        {!target && <EditKeysButton />}
      </div>
      {/* Every tab is two key rows tall, so switching tabs never resizes the terminal. */}
      <div className="h-[78px]">
        {tab === "panels"
          ? <PanelChips />
          : (
            <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${tabKeys.length / 2}, minmax(0, 1fr))` }}>
              {tabKeys.map((k) => <TapKey key={k.label} k={k} target={keys} className={cls} />)}
            </div>
          )}
      </div>
    </div>
  );
}
